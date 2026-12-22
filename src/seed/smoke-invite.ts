/**
 * Test de fum: invitația în cont trimisă de mână (`lib/account-invite.ts`).
 * Doar pe ramura dev; niciun email nu pleacă (transportul e înlocuit); pune la loc ce schimbă.
 *
 * Rulează: `pnpm payload run src/seed/smoke-invite.ts`
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'

const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: baza nu e ramura dev (${host}).`)

process.env.CHECKOUT_ONSITE = '1'
process.env.RESEND_API_KEY = 're_smoke_fara_trimitere'
const { sendAccountInvite } = await import('@/lib/account-invite')
const { accountInviteEmail } = await import('@/lib/email')

const payload = await getPayload({ config })
const sentMail: Array<{ to: unknown; subject: string; text: string }> = []
let failNext = false
payload.sendEmail = (async (message: { to: unknown; subject: string; text: string }) => {
  if (failNext) throw new Error('transport oprit (test)')
  sentMail.push(message)
}) as typeof payload.sendEmail

const rows = (result: unknown) => ((result as { rows?: Record<string, unknown>[] }).rows ?? [])
let failures = 0
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failures++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`)
}

const target = rows(
  await payload.db.drizzle.execute(sql`
    SELECT c."id", c."login_invite_sent_at" AS "before", c."customer_type" AS "type" FROM "customers" c
    WHERE EXISTS (SELECT 1 FROM "orders" o WHERE o."customer_id" = c."id" AND o."payment_status" = 'paid')
    ORDER BY (c."customer_type" = 'abonat') DESC, c."id" LIMIT 1
  `),
)[0]
if (!target) throw new Error('Niciun client cu o comandă plătită pe dev.')
const id = Number(target.id)
const empty = await payload.create({ collection: 'customers', data: { email: `smoke-invite-${Date.now()}@posta-lunii.test` }, overrideAccess: true })

try {
  await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_invite_sent_at" = NULL WHERE "id" = ${id}`)

  failNext = true
  const failed = await sendAccountInvite(payload, id)
  failNext = false
  const afterFail = rows(await payload.db.drizzle.execute(sql`SELECT "login_invite_sent_at" AS "at" FROM "customers" WHERE "id" = ${id}`))[0]
  check('email eșuat → netrimis, data rămâne goală', failed.status === 'not-sent' && afterFail.at === null, { failed, afterFail })

  const first = await sendAccountInvite(payload, id)
  check('prima invitație pleacă', first.status === 'sent' && sentMail.length === 1, first)
  check('linkul duce la /cont cu emailul clientului', /\/cont\?email=/.test(sentMail[0]?.text ?? ''))
  const saved = rows(await payload.db.drizzle.execute(sql`SELECT "login_invite_sent_at" AS "at" FROM "customers" WHERE "id" = ${id}`))[0]
  check('data invitației e salvată', saved.at !== null)

  const again = await sendAccountInvite(payload, id)
  check('dublu-click: a doua nu pleacă în același minut', again.status === 'not-sent' && sentMail.length === 1, again)

  await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_invite_sent_at" = now() - interval '2 minutes' WHERE "id" = ${id}`)
  failNext = true
  const failedResend = await sendAccountInvite(payload, id)
  failNext = false
  const kept = rows(await payload.db.drizzle.execute(sql`SELECT ("login_invite_sent_at" < now() - interval '1 minute') AS "old" FROM "customers" WHERE "id" = ${id}`))[0]
  check('retrimitere eșuată → data veche e pusă la loc', failedResend.status === 'not-sent' && kept.old === true, { failedResend, kept })
  const resend = await sendAccountInvite(payload, id)
  check('retrimiterea după un minut pleacă', resend.status === 'sent' && sentMail.length === 2, resend)

  const none = await sendAccountInvite(payload, Number(empty.id))
  check('client fără comandă plătită → refuzat', none.status === 'not-sent' && sentMail.length === 2, none)
  const missing = await sendAccountInvite(payload, 2_000_000_000)
  check('client inexistent → refuzat', missing.status === 'not-sent', missing)

  process.env.CHECKOUT_ONSITE = ''
  const closed = await sendAccountInvite(payload, id)
  process.env.CHECKOUT_ONSITE = '1'
  check('cont oprit pe site → refuzat', closed.status === 'not-sent' && sentMail.length === 2, closed)

  const sub = accountInviteEmail({ name: 'Ana', email: 'ana@example.com' })
  const one = accountInviteEmail({ name: 'Ana', email: 'ana@example.com', subscriber: false })
  check('abonat: textul despre abonament apare', /Abonamentul tău merge mai departe/.test(sub.text) && /abonamentul: îl poți anula/.test(sub.html))
  check('neabonat: fără textul despre abonament', !/bonamentul/.test(one.text) && !/bonamentul/.test(one.html))
} catch (error) {
  failures++
  console.error('FAIL excepție', error)
} finally {
  await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_invite_sent_at" = ${target.before ? new Date(target.before as string).toISOString() : null}::timestamptz WHERE "id" = ${id}`)
  await payload.delete({ collection: 'customers', id: empty.id, overrideAccess: true })
}
console.log(failures ? `${failures} verificări eșuate` : 'Toate verificările au trecut.')
process.exit(failures ? 1 : 0)
