import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { Campaign } from '@/payload-types'

import { customerTypeCondition, isCustomerType, paidOrdersOf } from './customer-type'
import { emailTestMode } from './email-test-mode'
import { newsletterMessage, renderNewsletterBody, toTestInbox, type NewsletterContent, type NewsletterMessage } from './newsletter-email'
import { notifyAdmin } from './notify'
import { defaultTransport, RESEND_BATCH_LIMIT, type NewsletterTransport, type SendOutcome } from './resend-batch'

/**
 * Trimiterea unei campanii de newsletter (F6-4), în loturi, reluabilă, fără dubluri.
 *
 * 1. **Pornirea** (`startCampaign`) fixează lista: un rând `newsletter_sends`
 *    pe client (unic pe campanie + client), într-o singură instrucțiune SQL cu
 *    trecerea campaniei din „Ciornă” în „Se trimite”.
 * 2. **Trimiterea** (`processCampaign`) ia câte 100 de rânduri, le marchează
 *    „Se trimite” cu o cheie de lot și le trimite la Resend cu acea cheie
 *    (`Idempotency-Key`). Un singur trimițător pe campanie odată (`lease_until`).
 * 3. **Reluarea**: rândurile rămase „Se trimite” (funcție oprită la jumătate)
 *    se retrimit cu aceeași cheie, deci Resend nu le dublează. Cheile țin 24 de
 *    ore: un lot întrerupt mai demult de 20 de ore devine „Eșuat” (rezultat
 *    nesigur), nu se retrimite.
 *
 * Trimiterea pornește din admin (`after()` în ruta `/api/newsletter/...`), se
 * reia din admin dacă s-a oprit și, ca plasă de siguranță, din cronul zilnic.
 */

const LEASE_SECONDS = 120
/** Pauza minimă între două cereri la Resend: ~3 pe secundă, sub limita de 10, cu loc pentru emailurile comenzilor. */
const MIN_INTERVAL_MS = 300
/** Încercări pe lot nesigur (rețea, 5xx) în aceeași rulare; apoi rămâne pentru rularea următoare. */
const UNCERTAIN_RETRIES = 2
/** La trimiterea pe rând: atâtea emailuri respinse la început, fără niciunul acceptat = cererea e greșită, nu adresele. */
const INVALID_STREAK = 5
/** Dezabonările se verifică din nou la atâtea loturi. */
const SKIP_EVERY = 20
/** Pe previzualizare pleacă doar primele câteva, la căsuța de test; restul se marchează „Sărit”. */
export const TEST_MODE_LIMIT = 3

type Row = Record<string, unknown>
type Sql = ReturnType<typeof sql>
const rowsOf = (result: unknown) => ((result as { rows?: Row[] }).rows ?? []) as Row[]
const exec = (payload: Payload, query: Sql) => payload.db.drizzle.execute(query)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `)

// ---------------------------------------------------------------------------
// Cui trimitem
// ---------------------------------------------------------------------------

export type Segment = Partial<NonNullable<Campaign['segment']>>

/** Id-urile clienților aleși (câmpul de relație vine ca id sau ca document, după `depth`). */
export function recipientIds(recipients: Segment['recipients']): number[] {
  const ids = (recipients ?? []).map((r) => (typeof r === 'object' && r !== null ? r.id : r))
  return [...new Set(ids.filter((id): id is number => Number.isInteger(id) && id > 0))]
}

/**
 * Condiția SQL pentru clientul `c`: abonat la newsletter și apoi, după modul ales:
 *
 * - **Doar clienții aleși**: unul dintre ei (cei dezabonați între timp se sar).
 * - **După filtre**: o comandă plătită care îndeplinește toate filtrele și, dacă
 *   e ales, tipul clientului (Abonat / Neabonat / Client, vezi `lib/customer-type.ts`),
 *   socotit pe produsul ales. Mai multe tipuri = oricare dintre ele.
 */
export function segmentCondition(segment: Segment | null | undefined): Sql {
  const subscribed = sql`c."newsletter_status" = 'subscribed'`
  if (segment?.mode === 'selected') {
    const ids = recipientIds(segment.recipients)
    return ids.length ? sql`${subscribed} AND c."id" IN (${list(ids.map(String))})` : sql`FALSE`
  }

  const lineFilter = segment?.lines?.length ? [sql`coalesce(o."product_line"::text, 'posta-lunii') IN (${list(segment.lines)})`] : []
  const filters: Sql[] = [...lineFilter]
  if (segment?.variants?.length) filters.push(sql`o."variant"::text IN (${list(segment.variants)})`)
  if (segment?.subscriptionStatuses?.length) filters.push(sql`o."subscription_status"::text IN (${list(segment.subscriptionStatuses)})`)
  if (segment?.deliveryMethods?.length) filters.push(sql`coalesce(o."delivery_method"::text, 'posta-romana') IN (${list(segment.deliveryMethods)})`)
  if (segment?.region === 'ro') filters.push(sql`coalesce(o."delivery_country", 'RO') = 'RO'`)
  if (segment?.region === 'abroad') filters.push(sql`coalesce(o."delivery_country", 'RO') <> 'RO'`)

  const conditions: Sql[] = [subscribed]
  const types = (segment?.customerTypes ?? []).filter(isCustomerType)
  if (types.length) conditions.push(sql`(${sql.join(types.map((type) => customerTypeCondition(type, filters, lineFilter)), sql` OR `)})`)
  else if (filters.length) conditions.push(sql`EXISTS (${paidOrdersOf(filters)})`)
  return sql.join(conditions, sql` AND `)
}

export async function countRecipients(payload: Payload, segment: Segment | null | undefined): Promise<number> {
  const [row] = rowsOf(await exec(payload, sql`SELECT count(*)::int AS "n" FROM "customers" c WHERE ${segmentCondition(segment)}`))
  return Number(row?.n ?? 0)
}

// ---------------------------------------------------------------------------
// Starea
// ---------------------------------------------------------------------------

export type CampaignProgress = {
  status: Campaign['status'] | 'missing'
  total: number
  sent: number
  failed: number
  skipped: number
  pending: number
  sending: number
  /** Un trimițător lucrează acum (lease valabil). */
  working: boolean
  /** „Se trimite”, dar nimeni nu lucrează și mai sunt emailuri: se poate relua. */
  stalled: boolean
  dryRun: boolean
  lastError: string | null
}

export async function campaignProgress(payload: Payload, id: number): Promise<CampaignProgress> {
  const [campaign] = rowsOf(
    await exec(
      payload,
      sql`SELECT "status", "dry_run" AS "dryRun", "last_error" AS "lastError", ("lease_until" IS NOT NULL AND "lease_until" > now()) AS "working" FROM "campaigns" WHERE "id" = ${id}`,
    ),
  )
  const counts: Record<string, number> = {}
  for (const row of rowsOf(await exec(payload, sql`SELECT "status", count(*)::int AS "n" FROM "newsletter_sends" WHERE "campaign_id" = ${id} GROUP BY "status"`))) {
    counts[String(row.status)] = Number(row.n)
  }
  const pending = counts.pending ?? 0
  const sending = counts.sending ?? 0
  const status = (campaign?.status as Campaign['status'] | undefined) ?? 'missing'
  const working = Boolean(campaign?.working)
  return {
    status,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    sent: counts.sent ?? 0,
    failed: counts.failed ?? 0,
    skipped: counts.skipped ?? 0,
    pending,
    sending,
    working,
    stalled: status === 'sending' && !working && pending + sending > 0,
    dryRun: Boolean(campaign?.dryRun),
    lastError: (campaign?.lastError as string | null) ?? null,
  }
}

/** Cifrele din `newsletter_sends` copiate pe campanie (coloanele din listă). */
async function saveCounts(payload: Payload, id: number) {
  await exec(
    payload,
    sql`UPDATE "campaigns" SET
      "total_count" = t."total", "sent_count" = t."sent", "failed_count" = t."failed", "skipped_count" = t."skipped", "updated_at" = now()
    FROM (
      SELECT count(*) AS "total",
        count(*) FILTER (WHERE "status" = 'sent') AS "sent",
        count(*) FILTER (WHERE "status" = 'failed') AS "failed",
        count(*) FILTER (WHERE "status" = 'skipped') AS "skipped"
      FROM "newsletter_sends" WHERE "campaign_id" = ${id}
    ) t
    WHERE "id" = ${id}`,
  )
}

// ---------------------------------------------------------------------------
// Pornire, oprire, reluare
// ---------------------------------------------------------------------------

export type StartResult = { ok: true; total: number } | { ok: false; error: string }

/** Ciornă → „Se trimite”, cu lista destinatarilor fixată în aceeași instrucțiune. */
export async function startCampaign(payload: Payload, id: number, startedBy: string): Promise<StartResult> {
  const campaign = (await payload.findByID({ collection: 'campaigns', id, depth: 0, overrideAccess: true, disableErrors: true })) as Campaign | null
  if (!campaign) return { ok: false, error: 'Campania nu există.' }
  if (campaign.status !== 'draft') return { ok: false, error: 'Campania a fost deja pornită.' }
  if (!renderNewsletterBody(campaign as NewsletterContent).text) return { ok: false, error: 'Campania nu are conținut.' }

  // Linkul de dezabonare: orice client abonat are un token (cei creați fără el, de exemplu din admin).
  await exec(
    payload,
    sql`UPDATE "customers" SET "newsletter_unsubscribe_token" = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
        WHERE "newsletter_unsubscribe_token" IS NULL AND "newsletter_status" = 'subscribed'`,
  )

  const [result] = rowsOf(
    await exec(
      payload,
      sql`WITH "started" AS (
        UPDATE "campaigns" SET "status" = 'sending', "started_at" = now(), "started_by" = ${startedBy}, "finished_at" = NULL, "last_error" = NULL, "updated_at" = now()
        WHERE "id" = ${id} AND "status" = 'draft'
        RETURNING "id"
      ), "inserted" AS (
        INSERT INTO "newsletter_sends" ("campaign_id", "customer_id", "email", "status")
        SELECT s."id", c."id", c."email", 'pending' FROM "started" s CROSS JOIN "customers" c
        WHERE ${segmentCondition(campaign.segment)}
        ON CONFLICT ("campaign_id", "customer_id") DO NOTHING
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM "started")::int AS "started", (SELECT count(*) FROM "inserted")::int AS "total"`,
    ),
  )
  if (!Number(result?.started)) return { ok: false, error: 'Campania a fost deja pornită.' }
  const total = Number(result?.total ?? 0)
  if (!total) {
    await exec(payload, sql`UPDATE "campaigns" SET "status" = 'draft', "started_at" = NULL, "started_by" = NULL WHERE "id" = ${id} AND "status" = 'sending'`)
    return { ok: false, error: 'Niciun destinatar: niciun client abonat la noutăți nu se potrivește alegerii.' }
  }
  await saveCounts(payload, id)
  payload.logger.info(`[posta-lunii] newsletter: campania ${id} pornită de ${startedBy}, ${total} destinatari`)
  return { ok: true, total }
}

/** „Oprește”: trimițătorul vede schimbarea la lotul următor și se oprește. */
export async function pauseCampaign(payload: Payload, id: number): Promise<boolean> {
  const rows = rowsOf(await exec(payload, sql`UPDATE "campaigns" SET "status" = 'paused', "updated_at" = now() WHERE "id" = ${id} AND "status" = 'sending' RETURNING "id"`))
  return rows.length > 0
}

/** „Reia” o campanie oprită (de om sau de o eroare de configurare). */
export async function resumeCampaign(payload: Payload, id: number): Promise<boolean> {
  const rows = rowsOf(
    await exec(payload, sql`UPDATE "campaigns" SET "status" = 'sending', "last_error" = NULL, "updated_at" = now() WHERE "id" = ${id} AND "status" = 'paused' RETURNING "id"`),
  )
  return rows.length > 0
}

// ---------------------------------------------------------------------------
// Trimiterea
// ---------------------------------------------------------------------------

export type ProcessOptions = {
  /** Cât lucrează această rulare (ms), sub `maxDuration` al rutei. */
  budgetMs?: number
  transport?: NewsletterTransport
}

type Recipient = { id: number; email: string; token: string | null }

/** Lotul: rândurile lui, în ordine, cu tokenul de dezabonare al clientului. */
async function batchRows(payload: Payload, id: number, key: string): Promise<Recipient[]> {
  return rowsOf(
    await exec(
      payload,
      sql`SELECT ns."id", ns."email", c."newsletter_unsubscribe_token" AS "token"
          FROM "newsletter_sends" ns JOIN "customers" c ON c."id" = ns."customer_id"
          WHERE ns."campaign_id" = ${id} AND ns."batch" = ${key} AND ns."status" = 'sending'
          ORDER BY ns."id"`,
    ),
  ).map((row) => ({ id: Number(row.id), email: String(row.email), token: (row.token as string | null) ?? null }))
}

/** Următoarele `RESEND_BATCH_LIMIT` rânduri „În așteptare” devin lotul `key`. */
async function claimBatch(payload: Payload, id: number, key: string): Promise<boolean> {
  const rows = rowsOf(
    await exec(
      payload,
      sql`UPDATE "newsletter_sends" SET "status" = 'sending', "batch" = ${key}, "claimed_at" = now(), "updated_at" = now()
          WHERE "id" IN (
            SELECT "id" FROM "newsletter_sends" WHERE "campaign_id" = ${id} AND "status" = 'pending' ORDER BY "id" LIMIT ${RESEND_BATCH_LIMIT} FOR UPDATE SKIP LOCKED
          )
          RETURNING "id"`,
    ),
  )
  return rows.length > 0
}

async function markRows(payload: Payload, ids: number[], status: 'failed' | 'skipped' | 'pending', error: string | null) {
  if (!ids.length) return
  const reset = status === 'pending' ? sql`, "batch" = NULL, "claimed_at" = NULL` : sql``
  await exec(
    payload,
    sql`UPDATE "newsletter_sends" SET "status" = ${status}, "error" = ${error}, "updated_at" = now() ${reset} WHERE "id" IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`,
  )
}

async function markSent(payload: Payload, sent: Array<{ id: number; resendId: string }>) {
  if (!sent.length) return
  const values = sql.join(sent.map((s) => sql`(${s.id}::int, ${s.resendId || null}::varchar)`), sql`, `)
  await exec(
    payload,
    sql`UPDATE "newsletter_sends" AS ns SET "status" = 'sent', "resend_id" = v."rid", "sent_at" = now(), "error" = NULL, "updated_at" = now()
        FROM (VALUES ${values}) AS v("id", "rid") WHERE ns."id" = v."id"`,
  )
}

/** Prelungește dreptul de a trimite; `false` = campania nu mai e „Se trimite” (oprită din admin). */
async function renewLease(payload: Payload, id: number): Promise<boolean> {
  const rows = rowsOf(
    await exec(
      payload,
      sql`UPDATE "campaigns" SET "lease_until" = now() + make_interval(secs => ${LEASE_SECONDS}) WHERE "id" = ${id} AND "status" = 'sending' RETURNING "id"`,
    ),
  )
  return rows.length > 0
}

async function stopWithError(payload: Payload, id: number, error: string) {
  await exec(payload, sql`UPDATE "campaigns" SET "status" = 'paused', "last_error" = ${error}, "updated_at" = now() WHERE "id" = ${id} AND "status" = 'sending'`)
  payload.logger.error(`[posta-lunii] newsletter: campania ${id} oprită — ${error}`)
}

export type ProcessResult = CampaignProgress & { busy?: boolean }

/**
 * Trimite loturi cât timp are buget. Se poate apela oricând și de oricâte ori:
 * dacă altcineva trimite deja (lease valabil), întoarce doar starea.
 */
export async function processCampaign(payload: Payload, id: number, options: ProcessOptions = {}): Promise<ProcessResult> {
  const budgetMs = options.budgetMs ?? 25_000
  const transport = options.transport ?? defaultTransport()
  const deadline = Date.now() + budgetMs

  const leased = rowsOf(
    await exec(
      payload,
      sql`UPDATE "campaigns" SET "lease_until" = now() + make_interval(secs => ${LEASE_SECONDS})
          WHERE "id" = ${id} AND "status" = 'sending' AND ("lease_until" IS NULL OR "lease_until" < now())
          RETURNING "id"`,
    ),
  )
  if (!leased.length) return { ...(await campaignProgress(payload, id)), busy: true }

  try {
    const campaign = (await payload.findByID({ collection: 'campaigns', id, depth: 0, overrideAccess: true })) as Campaign
    const content = campaign as NewsletterContent
    const rendered = renderNewsletterBody(content)
    if (transport.dryRun && !campaign.dryRun) await exec(payload, sql`UPDATE "campaigns" SET "dry_run" = true WHERE "id" = ${id}`)

    const testInbox = emailTestMode() ? process.env.EMAIL_TEST_INBOX?.trim() || null : null
    if (emailTestMode() && !testInbox && !transport.dryRun) {
      await stopWithError(payload, id, 'Previzualizare fără EMAIL_TEST_INBOX: emailurile nu pleacă nicăieri.')
      return campaignProgress(payload, id)
    }

    // Cine s-a dezabonat de la pornire nu mai primește (verificat la început și din nou la fiecare SKIP_EVERY loturi).
    const skipUnsubscribed = () =>
      exec(
        payload,
        sql`UPDATE "newsletter_sends" ns SET "status" = 'skipped', "error" = 'S-a dezabonat între timp', "updated_at" = now()
            FROM "customers" c WHERE ns."customer_id" = c."id" AND ns."campaign_id" = ${id} AND ns."status" = 'pending' AND c."newsletter_status" <> 'subscribed'`,
      )
    await skipUnsubscribed()
    // Loturile întrerupte demult nu se mai pot retrimite în siguranță (Resend uită cheia după 24 de ore).
    await exec(
      payload,
      sql`UPDATE "newsletter_sends" SET "status" = 'failed', "error" = 'Lot întrerupt acum peste 20 de ore: nu știm sigur dacă a plecat', "updated_at" = now()
          WHERE "campaign_id" = ${id} AND "status" = 'sending' AND "claimed_at" < now() - interval '20 hours'`,
    )
    // Loturile rămase „Se trimite” de la o rulare oprită: se retrimit primele, cu aceeași cheie.
    const queue: string[] = rowsOf(
      await exec(payload, sql`SELECT "batch" FROM "newsletter_sends" WHERE "campaign_id" = ${id} AND "status" = 'sending' AND "batch" IS NOT NULL GROUP BY "batch" ORDER BY min("id")`),
    ).map((row) => String(row.batch))
    const attempts = new Map<string, number>()
    // Loturile care au mai fost trimise o dată (rulare oprită, timeout): poate au plecat deja.
    // Rândurile lor nu se desfac niciodată; se reiau doar cu aceeași cheie.
    const maybeDelivered = new Set<string>(queue)
    let lastRequest = 0
    let batches = 0

    while (Date.now() < deadline - 3000) {
      if (!(await renewLease(payload, id))) break
      if (++batches % SKIP_EVERY === 0) await skipUnsubscribed()

      let key = queue.shift()
      if (!key) {
        key = `nl-${id}-${crypto.randomUUID()}`
        if (!(await claimBatch(payload, id, key))) break
      }
      const rows = await batchRows(payload, id, key)
      if (!rows.length) continue

      // Pe previzualizare: doar primele TEST_MODE_LIMIT ale campaniei pleacă (la căsuța de test).
      let deliver = rows
      if (testInbox) {
        const [sentSoFar] = rowsOf(await exec(payload, sql`SELECT count(*)::int AS "n" FROM "newsletter_sends" WHERE "campaign_id" = ${id} AND "status" = 'sent'`))
        const room = Math.max(0, TEST_MODE_LIMIT - Number(sentSoFar?.n ?? 0))
        deliver = rows.slice(0, room)
        await markRows(payload, rows.slice(room).map((r) => r.id), 'skipped', `Previzualizare: doar primele ${TEST_MODE_LIMIT} pleacă, la căsuța de test`)
        if (!deliver.length) continue
      }
      const withoutToken = deliver.filter((r) => !r.token)
      await markRows(payload, withoutToken.map((r) => r.id), 'failed', 'Clientul nu are token de dezabonare')
      deliver = deliver.filter((r) => r.token)
      if (!deliver.length) continue

      const messages: NewsletterMessage[] = deliver.map((r) => {
        const message = newsletterMessage(content, rendered, { email: r.email, token: r.token! }, { campaignId: id })
        return testInbox ? toTestInbox(message, testInbox) : message
      })

      const wait = MIN_INTERVAL_MS - (Date.now() - lastRequest)
      if (wait > 0) await sleep(wait)
      lastRequest = Date.now()
      const outcome: SendOutcome = await transport.batch(messages, key)

      switch (outcome.kind) {
        case 'sent':
          await markSent(payload, deliver.map((r, i) => ({ id: r.id, resendId: outcome.ids[i] ?? '' })))
          break
        case 'rate-limited':
          // Lot nou: nu a plecat nimic, se desface și se reia. Lot care a mai fost trimis o dată:
          // poate a plecat atunci, deci rămâne „Se trimite” și se reia cu aceeași cheie.
          if (maybeDelivered.has(key)) queue.unshift(key)
          else await markRows(payload, deliver.map((r) => r.id), 'pending', null)
          if (Date.now() + outcome.retryAfterMs > deadline - 3000) return await finish(payload, id, campaign)
          await sleep(outcome.retryAfterMs)
          break
        case 'quota':
        case 'auth':
          if (!maybeDelivered.has(key)) await markRows(payload, deliver.map((r) => r.id), 'pending', null)
          await stopWithError(payload, id, outcome.kind === 'quota' ? `Limita de emailuri a contului Resend e atinsă: ${outcome.message}` : `Resend refuză trimiterea: ${outcome.message}`)
          return await finish(payload, id, campaign)
        case 'invalid': {
          // Un email greșit oprește tot lotul (nu a plecat nimic): îi trimitem pe rând, ca să-l găsim doar pe el.
          // Pe rând tot cu dreptul de a trimite prelungit și în bugetul rulării; ce nu apucăm revine „În așteptare”.
          const release = (from: number) => markRows(payload, deliver.slice(from).map((r) => r.id), 'pending', null)
          const rejected: Array<{ id: number; message: string }> = []
          let i = 0
          let retries = 0
          while (i < deliver.length) {
            if (Date.now() > deadline - 3000 || !(await renewLease(payload, id))) {
              await markRows(payload, rejected.map((r) => r.id), 'failed', 'Respins de Resend')
              await release(i)
              return await finish(payload, id, campaign)
            }
            const r = deliver[i]
            const single = await transport.one(messages[i], `${key}-${r.id}`)
            if (single.kind === 'sent') {
              await markSent(payload, [{ id: r.id, resendId: single.ids[0] ?? '' }])
            } else if (single.kind === 'invalid') {
              rejected.push({ id: r.id, message: single.message })
              // Primele emailuri respinse toate: problema e a cererii (expeditor, antet), nu a unei adrese.
              if (rejected.length === i + 1 && rejected.length >= INVALID_STREAK && deliver.length > INVALID_STREAK) {
                await release(0)
                await stopWithError(payload, id, `Resend respinge emailurile campaniei: ${single.message}`)
                return await finish(payload, id, campaign)
              }
            } else if (single.kind === 'rate-limited' && retries < 5 && Date.now() + single.retryAfterMs < deadline - 3000) {
              // Nu a plecat: același email, după pauză.
              retries += 1
              await sleep(single.retryAfterMs)
              continue
            } else if (single.kind === 'rate-limited' || single.kind === 'quota' || single.kind === 'auth') {
              // Nu a plecat nimic din ce a rămas: revine „În așteptare”, nu „Eșuat”.
              await markRows(payload, rejected.map((x) => x.id), 'failed', 'Respins de Resend')
              await release(i)
              if (single.kind !== 'rate-limited') {
                await stopWithError(payload, id, single.kind === 'quota' ? `Limita de emailuri a contului Resend e atinsă: ${single.message}` : `Resend refuză trimiterea: ${single.message}`)
              }
              return await finish(payload, id, campaign)
            } else {
              await markRows(payload, [r.id], 'failed', `Rezultat nesigur: ${single.kind}`)
            }
            i += 1
            await sleep(MIN_INTERVAL_MS)
          }
          for (const r of rejected) await markRows(payload, [r.id], 'failed', `Respins de Resend: ${r.message}`)
          break
        }
        case 'key-conflict':
          await markRows(payload, deliver.map((r) => r.id), 'failed', `Rezultat nesigur (cheie Resend refolosită): ${outcome.message}`)
          break
        case 'busy':
        case 'uncertain': {
          // Poate a plecat, poate nu: rândurile rămân „Se trimite” și se retrimit cu aceeași cheie.
          const tries = (attempts.get(key) ?? 0) + 1
          attempts.set(key, tries)
          maybeDelivered.add(key)
          if (tries > UNCERTAIN_RETRIES) {
            await exec(payload, sql`UPDATE "campaigns" SET "last_error" = ${`Resend nu răspunde clar (${outcome.kind === 'busy' ? 'cerere în lucru' : outcome.message}); se reia automat.`} WHERE "id" = ${id}`)
            return await finish(payload, id, campaign)
          }
          queue.unshift(key)
          await sleep(2000 * tries)
          break
        }
      }
    }
    return await finish(payload, id, campaign)
  } finally {
    await exec(payload, sql`UPDATE "campaigns" SET "lease_until" = NULL WHERE "id" = ${id}`)
  }
}

/** Cifrele pe campanie; fără emailuri rămase → „Trimisă” și o notificare către admin (o singură dată). */
async function finish(payload: Payload, id: number, campaign: Campaign): Promise<CampaignProgress> {
  await saveCounts(payload, id)
  const progress = await campaignProgress(payload, id)
  if (progress.status === 'sending' && progress.pending + progress.sending === 0) {
    const done = rowsOf(
      await exec(payload, sql`UPDATE "campaigns" SET "status" = 'sent', "finished_at" = now(), "updated_at" = now() WHERE "id" = ${id} AND "status" = 'sending' RETURNING "id"`),
    )
    if (done.length) {
      payload.logger.info(`[posta-lunii] newsletter: campania ${id} trimisă — ${progress.sent} trimise, ${progress.failed} eșuate, ${progress.skipped} sărite`)
      await notifyAdmin(payload, {
        title: progress.dryRun ? 'Campanie simulată (fără Resend)' : 'Campanie trimisă',
        intro: `„${campaign.subject}” a plecat.`,
        rows: [
          ['Trimise', String(progress.sent)],
          ['Eșuate', progress.failed ? String(progress.failed) : null],
          ['Sărite', progress.skipped ? String(progress.skipped) : null],
        ],
        adminPath: `/admin/collections/campaigns/${id}`,
      })
      return { ...progress, status: 'sent' }
    }
  }
  return progress
}

/** Cronul: campaniile rămase „Se trimite” fără nimeni care să lucreze la ele (pagina închisă, funcție oprită). */
export async function resumeStalledCampaigns(payload: Payload, budgetMs: number): Promise<Array<{ id: number; result: ProcessResult }>> {
  const deadline = Date.now() + budgetMs
  const stalled = rowsOf(
    await exec(payload, sql`SELECT "id" FROM "campaigns" WHERE "status" = 'sending' AND ("lease_until" IS NULL OR "lease_until" < now()) ORDER BY "started_at"`),
  )
  const results: Array<{ id: number; result: ProcessResult }> = []
  for (const row of stalled) {
    const left = deadline - Date.now()
    if (left < 10_000) break
    const id = Number(row.id)
    results.push({ id, result: await processCampaign(payload, id, { budgetMs: left }) })
  }
  return results
}

/** Evidența trimiterilor se păstrează 3 ani (Politica de confidențialitate, §5); campaniile rămân, fără destinatari. */
export async function purgeOldSends(payload: Payload): Promise<number> {
  const rows = rowsOf(await exec(payload, sql`DELETE FROM "newsletter_sends" WHERE "created_at" < now() - interval '3 years' RETURNING 1`))
  return rows.length
}

/** Proba: același email ca al clienților, cu un link de dezabonare care nu schimbă nimic. */
export async function sendTestEmail(payload: Payload, id: number, to: string, transport: NewsletterTransport = defaultTransport()) {
  const campaign = (await payload.findByID({ collection: 'campaigns', id, depth: 0, overrideAccess: true, disableErrors: true })) as Campaign | null
  if (!campaign) return { ok: false as const, error: 'Campania nu există.' }
  const content = { ...(campaign as NewsletterContent), subject: `[PROBĂ] ${campaign.subject}` }
  const rendered = renderNewsletterBody(content)
  if (!rendered.text) return { ok: false as const, error: 'Campania nu are conținut.' }
  let message = newsletterMessage(content, rendered, { email: to, token: 'proba' })
  const testInbox = emailTestMode() ? process.env.EMAIL_TEST_INBOX?.trim() : null
  if (emailTestMode()) {
    if (!testInbox && !transport.dryRun) return { ok: false as const, error: 'Previzualizare fără EMAIL_TEST_INBOX: proba nu are unde pleca.' }
    if (testInbox) message = toTestInbox(message, testInbox)
  }
  const outcome = await transport.one(message, `nl-proba-${id}-${crypto.randomUUID()}`)
  if (outcome.kind !== 'sent') return { ok: false as const, error: 'message' in outcome ? outcome.message : `Resend: ${outcome.kind}` }
  await exec(payload, sql`UPDATE "campaigns" SET "test_sent_at" = now(), "test_sent_to" = ${message.to.join(', ')} WHERE "id" = ${id}`)
  return { ok: true as const, to: message.to.join(', '), dryRun: transport.dryRun }
}
