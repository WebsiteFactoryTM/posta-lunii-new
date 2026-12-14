/**
 * Test de fum pentru newsletter (F6), doar pe ramura dev. Nu pleacă niciun email:
 * trimiterea folosește un transport fals care ține minte ce i s-a dat. Verifică:
 * segmentele (SQL-ul fiecărui filtru), proba, pornirea (o singură dată, cu lista
 * fixată), blocarea textului după pornire, dezabonarea din link, o rulare oprită
 * la mijlocul unui lot și reluată cu aceeași cheie, emailul respins, doi
 * trimițători deodată, oprirea / reluarea, previzualizarea (doar 3, la căsuța de
 * test) și ștergerea unui client (GDPR). La final șterge tot ce a creat.
 *
 * Rulează: `pnpm payload run src/seed/smoke-newsletter.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'

import { refreshCustomerTypes } from '@/lib/customer-type'
import { unsubscribeByToken } from '@/lib/newsletter-preferences'
import type { NewsletterMessage } from '@/lib/newsletter-email'
import {
  campaignProgress,
  countRecipients,
  pauseCampaign,
  processCampaign,
  resumeCampaign,
  sendTestEmail,
  startCampaign,
  TEST_MODE_LIMIT,
  type Segment,
} from '@/lib/newsletter-send'
import type { NewsletterTransport, SendOutcome } from '@/lib/resend-batch'
import type { Campaign, Customer, Order, Shipment } from '@/payload-types'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (process.env.RESEND_API_KEY) throw new Error('Refuz: RESEND_API_KEY e setată; testul nu trebuie să poată trimite emailuri.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}
const db = payload.db.drizzle
const rows = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows?: Array<Record<string, unknown>> }).rows ?? []

/** Transportul fals: ține minte fiecare cerere; `reply` decide răspunsul. */
type Call = { kind: 'batch' | 'one'; key: string; to: string[]; subject: string; html: string; headers: Record<string, string> }
function fakeTransport(reply: (call: Call, index: number) => SendOutcome | Promise<SendOutcome> = () => ({ kind: 'sent', ids: [] })) {
  const calls: Call[] = []
  const record = (kind: Call['kind'], messages: NewsletterMessage[], key: string) => {
    const call = { kind, key, to: messages.flatMap((m) => m.to), subject: messages[0]?.subject ?? '', html: messages[0]?.html ?? '', headers: messages[0]?.headers ?? {} }
    calls.push(call)
    return call
  }
  const answer = async (call: Call, count: number): Promise<SendOutcome> => {
    const outcome = await reply(call, calls.length - 1)
    return outcome.kind === 'sent' && !outcome.ids.length ? { kind: 'sent', ids: Array.from({ length: count }, (_, i) => `fals-${call.key}-${i}`) } : outcome
  }
  const transport: NewsletterTransport = {
    dryRun: false,
    batch: (messages, key) => answer(record('batch', messages, key), messages.length),
    one: (message, key) => answer(record('one', [message], key), 1),
  }
  return { transport, calls }
}

const stamp = Date.now()
const mail = (name: string) => `smoke-nl-${stamp}-${name}@example.com`
const token = (name: string) => `smoke${stamp}${name}`.padEnd(32, 'x')
const paragraph = (text: string) => ({ type: 'paragraph', version: 1, direction: 'ltr', format: '', indent: 0, children: [{ type: 'text', text, format: 0, version: 1, detail: 0, mode: 'normal', style: '' }] })
const body: Campaign['body'] = { root: { type: 'root', version: 1, direction: 'ltr', format: '', indent: 0, children: [paragraph('Bună! Ediția nouă pleacă luni.')] } }

const customers: Customer[] = []
const orders: number[] = []
const shipments: number[] = []
const campaigns: number[] = []
const savedEnv = { EMAIL_TEST_INBOX: process.env.EMAIL_TEST_INBOX, VERCEL_ENV: process.env.VERCEL_ENV }
delete process.env.EMAIL_TEST_INBOX
if (process.env.VERCEL_ENV === 'preview') delete process.env.VERCEL_ENV

try {
  // --- Segmentele: SQL-ul fiecărui filtru rulează și nu depășește totalul ---
  const segments: Array<[string, Segment]> = [
    ['toți', {}],
    ['Poșta Lunii', { lines: ['posta-lunii'] }],
    ['Poșta Secretă, abonați', { lines: ['posta-secreta'], customerTypes: ['abonat'] }],
    ['neabonați', { customerTypes: ['neabonat'] }],
    ['abonați sau neabonați', { customerTypes: ['abonat', 'neabonat'] }],
    ['clienți (magazin)', { customerTypes: ['client'] }],
    ['abonament lunar activ / restant', { variants: ['anual-recurent'], subscriptionStatuses: ['active', 'past_due'] }],
    ['easybox, România', { deliveryMethods: ['sameday-easybox'], region: 'ro' }],
    ['străinătate', { region: 'abroad' }],
  ]
  const before = await countRecipients(payload, {})
  for (const [label, segment] of segments) {
    const n = await countRecipients(payload, segment)
    check(`segment „${label}”: ${n}`, n >= 0 && n <= before)
  }

  // --- Clienții de test ---
  const make = async (name: string, status: 'subscribed' | 'unsubscribed' | 'none', withToken = true) => {
    const doc = (await payload.create({
      collection: 'customers',
      overrideAccess: true,
      depth: 0,
      data: { email: mail(name), name: `Test ${name}`, newsletter: { status, unsubscribeToken: withToken ? token(name) : null } },
    })) as Customer
    customers.push(doc)
    return doc
  }
  const ana = await make('ana', 'subscribed')
  const bob = await make('bob', 'subscribed')
  const dan = await make('dan', 'unsubscribed')
  await make('ema', 'none')
  const fane = await make('fane', 'subscribed')
  const gelu = await make('gelu', 'subscribed', false)
  check('abonat: data abonării pusă de hook', Boolean(ana.newsletter?.subscribedAt))
  const after = await countRecipients(payload, {})
  check('se numără doar cei abonați (ana, bob, fane, gelu)', after === before + 4, { before, after })

  // --- Tipul clientului: calculat din comenzi, salvat pe client, folosit de filtre ---
  const typeOf = async (id: number) => String((await rows(sql`SELECT "customer_type" AS "t" FROM "customers" WHERE "id" = ${id}`))[0]?.t)
  const countType = (types: Segment['customerTypes'], lines?: Segment['lines']) => countRecipients(payload, { customerTypes: types, lines })
  const baseAbonat = await countType(['abonat'])
  const baseNeabonat = await countType(['neabonat'])
  const basePsNeabonat = await countType(['neabonat'], ['posta-secreta'])
  check('client nou fără comenzi: „Fără comandă plătită”', (await typeOf(ana.id)) === 'none')
  const order = async (name: string, data: Partial<Order>) => {
    const doc = (await payload.create({
      collection: 'orders',
      overrideAccess: true,
      depth: 0,
      data: { reference: `SMOKE-NL-${stamp}-${name}`, email: mail(name).toUpperCase(), name: `Test ${name}`, paymentStatus: 'paid', source: 'site', ...data },
    })) as Order
    orders.push(doc.id)
    return doc
  }
  // ana: abonament cu plată lunară, activ; bob: un singur plic Poșta Secretă (email cu litere mari: se leagă tot);
  // fane: abonament integral, un plic încă de trimis.
  const anaOrder = await order('ana', { customer: ana.id, productLine: 'posta-lunii', variant: 'anual-recurent', subscriptionStatus: 'active' })
  const bobOrder = await order('bob', { productLine: 'posta-secreta', variant: 'lunar' })
  const faneOrder = await order('fane', { customer: fane.id, productLine: 'posta-lunii', variant: 'anual-integral' })
  const envelope = (await payload.create({
    collection: 'shipments',
    overrideAccess: true,
    depth: 0,
    data: { order: faneOrder.id, edition: '2099-01', sequence: 1, key: `smoke-nl-${stamp}-fane-1`, status: 'pending', carrier: 'posta-romana', deliveryType: 'home' },
  })) as Shipment
  shipments.push(envelope.id)
  const scoped = await refreshCustomerTypes(payload, { orderIds: [anaOrder.id], references: [bobOrder.reference] })
  check('recalculare doar pentru comenzile date (ana, bob)', scoped === 2 && (await typeOf(fane.id)) === 'none', { scoped })
  const changed = await refreshCustomerTypes(payload, { paymentIds: [], orderIds: [faneOrder.id] })
  check('recalculare după comandă (fane)', changed === 1, { changed })
  check('ana: Abonat (abonament activ)', (await typeOf(ana.id)) === 'abonat')
  check('bob: Neabonat (un singur plic)', (await typeOf(bob.id)) === 'neabonat')
  check('fane: Abonat (integral, plic de trimis)', (await typeOf(fane.id)) === 'abonat')
  check('gelu: Fără comandă plătită', (await typeOf(gelu.id)) === 'none')
  check('a doua recalculare nu mai schimbă nimic', (await refreshCustomerTypes(payload, { orderIds: [anaOrder.id, bobOrder.id, faneOrder.id] })) === 0)
  check('filtrul „Abonat”: +2 (ana, fane)', (await countType(['abonat'])) === baseAbonat + 2)
  check('filtrul „Neabonat”: +1 (bob)', (await countType(['neabonat'])) === baseNeabonat + 1)
  check('„Neabonat” la Poșta Secretă: +1 (bob)', (await countType(['neabonat'], ['posta-secreta'])) === basePsNeabonat + 1)
  // Plicul lui fane pleacă: abonamentul integral s-a încheiat.
  await payload.update({ collection: 'shipments', id: envelope.id, overrideAccess: true, depth: 0, data: { status: 'sent' } })
  check('filtrul campaniei vede imediat: fane nu mai e Abonat', (await countType(['abonat'])) === baseAbonat + 1)
  await refreshCustomerTypes(payload)
  check('după recalcularea zilnică: fane Neabonat', (await typeOf(fane.id)) === 'neabonat')
  await payload.update({ collection: 'orders', id: anaOrder.id, overrideAccess: true, depth: 0, data: { subscriptionStatus: 'canceled' } })
  await refreshCustomerTypes(payload, { references: [anaOrder.reference] })
  check('abonament anulat: ana Neabonat', (await typeOf(ana.id)) === 'neabonat')

  // --- Doar clienții aleși ---
  const picked = await countRecipients(payload, { mode: 'selected', recipients: [ana.id, dan.id, { ...bob, id: bob.id }] })
  check('clienți aleși: doar cei abonați (ana, bob; dan e dezabonat)', picked === 2, { picked })
  check('clienți aleși, listă goală: nimeni', (await countRecipients(payload, { mode: 'selected', recipients: [] })) === 0)
  check('clienți aleși: filtrele se ignoră', (await countRecipients(payload, { mode: 'selected', recipients: [ana.id], customerTypes: ['client'] })) === 1)

  // --- Campania din admin (cu drepturile unui om, nu ale serverului) ---
  const { docs: [admin] } = await payload.find({ collection: 'users', limit: 1, depth: 0, overrideAccess: true })
  if (!admin) throw new Error('Niciun utilizator admin pe dev.')
  const user = { ...admin, collection: 'users' as const }
  const campaign = (await payload.create({
    collection: 'campaigns',
    user,
    overrideAccess: false,
    depth: 0,
    // Ce ar trimite un formular vechi sau o copie a unei campanii trimise: starea și cifrele se ignoră.
    data: { subject: `Test newsletter ${stamp}`, brand: 'posta-lunii', preheader: 'Ce e în plic', body, segment: { mode: 'filters', region: 'all' }, status: 'sent', sentCount: 99 },
  })) as Campaign
  campaigns.push(campaign.id)
  check('campanie nouă: ciornă, fără cifre (chiar dacă formularul trimite altceva)', campaign.status === 'draft' && !campaign.sentCount, { status: campaign.status, sent: campaign.sentCount })
  const edited = (await payload.update({ collection: 'campaigns', id: campaign.id, user, overrideAccess: false, depth: 0, data: { status: 'sent', subject: `Test newsletter ${stamp} (2)` } })) as Campaign
  check('din formular: starea nu se schimbă, subiectul da', edited.status === 'draft' && edited.subject.endsWith('(2)'), { status: edited.status })

  // --- Proba ---
  const probe = fakeTransport()
  const test = await sendTestEmail(payload, campaign.id, 'admin@example.com', probe.transport)
  const probeCall = probe.calls[0]
  check('proba: un email, la admin, marcat [PROBĂ], cu linkul de probă', test.ok && probe.calls.length === 1 && probeCall?.to[0] === 'admin@example.com' && probeCall.subject.startsWith('[PROBĂ]') && probeCall.html.includes('/dezabonare?t=proba'), { test, call: probeCall && { to: probeCall.to, subject: probeCall.subject } })
  check('proba: data și adresa salvate', Boolean((await payload.findByID({ collection: 'campaigns', id: campaign.id, depth: 0, overrideAccess: true })).testSentAt))

  // --- Pornirea ---
  const started = await startCampaign(payload, campaign.id, 'smoke')
  check('pornită, cu toți abonații', started.ok && started.total === after, started)
  const again = await startCampaign(payload, campaign.id, 'smoke')
  check('a doua pornire: refuzată', !again.ok, again)
  const [tokenRow] = await rows(sql`SELECT "newsletter_unsubscribe_token" AS "t" FROM "customers" WHERE "id" = ${gelu.id}`)
  check('clientul abonat fără token a primit unul la pornire', Boolean(tokenRow?.t))
  // Din admin (drepturi pe câmp): modificarea se ignoră; din server (fără drepturi): hook-ul o refuză.
  await payload.update({ collection: 'campaigns', id: campaign.id, user, overrideAccess: false, depth: 0, data: { subject: 'Alt subiect' } })
  const kept = (await payload.findByID({ collection: 'campaigns', id: campaign.id, depth: 0, overrideAccess: true })).subject
  let refusedByHook = false
  try {
    await payload.update({ collection: 'campaigns', id: campaign.id, overrideAccess: true, depth: 0, data: { subject: 'Alt subiect' } })
  } catch {
    refusedByHook = true
  }
  check('după pornire, subiectul nu se mai poate schimba (admin: ignorat; server: refuzat)', kept !== 'Alt subiect' && refusedByHook, { kept, refusedByHook })

  // --- Dezabonarea din link ---
  check('link de dezabonare: gata', (await unsubscribeByToken(payload, token('fane'))) === 'done')
  check('a doua oară: deja dezabonat', (await unsubscribeByToken(payload, token('fane'))) === 'already')
  check('linkul din probă: nu schimbă nimic', (await unsubscribeByToken(payload, 'proba')) === 'test')
  check('token inexistent / greșit: invalid', (await unsubscribeByToken(payload, 'y'.repeat(40))) === 'invalid' && (await unsubscribeByToken(payload, "x' OR 1=1")) === 'invalid')
  const fresh = (await payload.findByID({ collection: 'customers', id: fane.id, depth: 0, overrideAccess: true })) as Customer
  check('dezabonat: starea și data', fresh.newsletter?.status === 'unsubscribed' && Boolean(fresh.newsletter?.unsubscribedAt))

  // --- Rulare oprită în mijlocul unui lot (funcția omorâtă după ce a luat lotul) ---
  const crash = fakeTransport(() => {
    throw new Error('funcția a fost oprită')
  })
  let crashed = false
  try {
    await processCampaign(payload, campaign.id, { budgetMs: 20_000, transport: crash.transport })
  } catch {
    crashed = true
  }
  const orphanKey = crash.calls[0]?.key
  const stuck = await rows(sql`SELECT count(*)::int AS "n" FROM "newsletter_sends" WHERE "campaign_id" = ${campaign.id} AND "status" = 'sending' AND "batch" = ${orphanKey ?? ''}`)
  check('oprită: lotul rămâne „Se trimite”, cu cheia lui', crashed && Boolean(orphanKey) && Number(stuck[0]?.n) > 0, { orphanKey, stuck: stuck[0]?.n })
  const skipped = await rows(sql`SELECT "status" FROM "newsletter_sends" WHERE "campaign_id" = ${campaign.id} AND "customer_id" = ${fane.id}`)
  check('cine s-a dezabonat după pornire: sărit', skipped[0]?.status === 'skipped', skipped[0])
  check('lease-ul eliberat după oprire', (await campaignProgress(payload, campaign.id)).stalled)

  // --- Reluarea: același lot, aceeași cheie; Resend respinge lotul pentru un email greșit ---
  const resume = fakeTransport(async (call) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    if (call.kind === 'batch' && call.key === orphanKey) return { kind: 'invalid', message: 'Invalid `to` field' }
    if (call.kind === 'one' && call.to[0] === ana.email) return { kind: 'invalid', message: 'Invalid `to` field' }
    return { kind: 'sent', ids: [] }
  })
  const [first, second] = await Promise.all([
    processCampaign(payload, campaign.id, { budgetMs: 60_000, transport: resume.transport }),
    new Promise((resolve) => setTimeout(resolve, 500)).then(() => processCampaign(payload, campaign.id, { budgetMs: 60_000, transport: resume.transport })),
  ])
  check('doi trimițători deodată: al doilea doar citește starea', !first.busy && Boolean(second.busy), { first: first.busy, second: second.busy })
  check('reluarea începe cu lotul oprit, cu aceeași cheie', resume.calls[0]?.key === orphanKey, resume.calls[0]?.key)
  const singles = resume.calls.filter((c) => c.kind === 'one')
  check('lot respins: trimise pe rând, cu chei derivate', singles.length > 0 && singles.every((c) => c.key.startsWith(`${orphanKey}-`)), singles.length)
  const done = await campaignProgress(payload, campaign.id)
  check('campania: trimisă; ana eșuată, fane sărit, ceilalți trimiși', done.status === 'sent' && done.failed === 1 && done.skipped === 1 && done.sent === after - 2 && done.pending + done.sending === 0, done)
  const anaRow = await rows(sql`SELECT "status", "error" FROM "newsletter_sends" WHERE "campaign_id" = ${campaign.id} AND "customer_id" = ${ana.id}`)
  check('ana: eșuat, cu motivul de la Resend', anaRow[0]?.status === 'failed' && String(anaRow[0]?.error).includes('Respins'), anaRow[0])
  const allTo = resume.calls.filter((c) => c.kind === 'one' || c.key !== orphanKey).flatMap((c) => c.to)
  check('nimeni nu primește de două ori', new Set(allTo).size === allTo.length, allTo.length)
  const header = resume.calls.find((c) => c.kind === 'one')?.headers ?? {}
  check('fiecare email: dezabonare dintr-un clic (RFC 8058)', header['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && /\/api\/dezabonare\?t=/.test(header['List-Unsubscribe'] ?? ''), header)
  const counts = (await payload.findByID({ collection: 'campaigns', id: campaign.id, depth: 0, overrideAccess: true })) as Campaign
  check('cifrele salvate pe campanie', counts.sentCount === done.sent && counts.failedCount === 1 && counts.skippedCount === 1 && Boolean(counts.finishedAt), { sent: counts.sentCount, failed: counts.failedCount })
  check('o campanie trimisă nu mai pornește', !(await startCampaign(payload, campaign.id, 'smoke')).ok)

  // --- Previzualizarea (Vercel Preview pe baza dev): doar primele 3, la căsuța de test ---
  process.env.EMAIL_TEST_INBOX = 'test@example.org'
  await make('hugo', 'subscribed')
  await make('ion', 'subscribed')
  const preview = (await payload.create({ collection: 'campaigns', overrideAccess: true, depth: 0, data: { subject: `Test previzualizare ${stamp}`, brand: 'posta-secreta', body, segment: { mode: 'filters', region: 'all' }, status: 'draft' } })) as Campaign
  campaigns.push(preview.id)
  const previewStart = await startCampaign(payload, preview.id, 'smoke')
  check('previzualizare: pornită', previewStart.ok, previewStart)
  check('oprită: nimeni nu mai lucrează la ea', await pauseCampaign(payload, preview.id))
  const idle = fakeTransport()
  const paused = await processCampaign(payload, preview.id, { budgetMs: 10_000, transport: idle.transport })
  check('oprită: nu trimite nimic', idle.calls.length === 0 && paused.status === 'paused', paused.status)
  check('reluată', await resumeCampaign(payload, preview.id))
  const inbox = fakeTransport()
  const previewDone = await processCampaign(payload, preview.id, { budgetMs: 60_000, transport: inbox.transport })
  const previewTo = inbox.calls.flatMap((c) => c.to)
  const expected = Math.min(TEST_MODE_LIMIT, previewStart.ok ? previewStart.total : 0)
  check(`previzualizare: ${expected} emailuri, toate la căsuța de test`, previewTo.length === expected && previewTo.every((to) => to === 'test@example.org'), previewTo)
  check('previzualizare: destinatarul real în subiect, restul sărit', inbox.calls[0]?.subject.startsWith('[TEST → ') === true && previewDone.sent === expected && previewDone.skipped === previewDone.total - expected && previewDone.skipped > 0 && previewDone.status === 'sent', {
    subject: inbox.calls[0]?.subject,
    sent: previewDone.sent,
    skipped: previewDone.skipped,
  })
  delete process.env.EMAIL_TEST_INBOX

  // --- Ștergerea unui client (GDPR): evidența trimiterilor lui pleacă odată cu el ---
  await payload.delete({ collection: 'customers', id: ana.id, overrideAccess: true })
  customers.splice(customers.indexOf(ana), 1)
  const gone = await rows(sql`SELECT count(*)::int AS "n" FROM "newsletter_sends" WHERE "customer_id" = ${ana.id}`)
  check('client șters: și trimiterile lui', Number(gone[0]?.n) === 0, gone[0])
  let refused = false
  try {
    await payload.delete({ collection: 'campaigns', id: campaign.id, overrideAccess: true })
  } catch {
    refused = true
  }
  check('o campanie trimisă nu se poate șterge din admin', refused)
} catch (error) {
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (campaigns.length) {
    await db.execute(sql`DELETE FROM "newsletter_sends" WHERE "campaign_id" IN (${sql.join(campaigns.map((id) => sql`${id}`), sql`, `)})`)
    await payload.delete({ collection: 'campaigns', where: { id: { in: campaigns } }, overrideAccess: true })
  }
  if (shipments.length) await payload.delete({ collection: 'shipments', where: { id: { in: shipments } }, overrideAccess: true })
  if (orders.length) await payload.delete({ collection: 'orders', where: { id: { in: orders } }, overrideAccess: true })
  if (customers.length) await payload.delete({ collection: 'customers', where: { id: { in: customers.map((c) => c.id) } }, overrideAccess: true })
  const left = await rows(sql`SELECT (SELECT count(*) FROM "customers" WHERE "email" LIKE ${`smoke-nl-${stamp}-%`})::int AS "c", (SELECT count(*) FROM "campaigns" WHERE "subject" LIKE ${`%${stamp}%`})::int AS "k", (SELECT count(*) FROM "orders" WHERE "reference" LIKE ${`SMOKE-NL-${stamp}-%`})::int AS "o"`)
  console.log(`curățat: ${left[0]?.c ?? '?'} clienți, ${left[0]?.o ?? '?'} comenzi și ${left[0]?.k ?? '?'} campanii de test rămase (trebuie 0)`)
}
process.exit()
