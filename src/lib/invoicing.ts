/**
 * Emiterea facturii unei plăți (Faza 3), cu stări în baza de date (§4.4):
 *
 *   none → issuing → issued
 *                  → failed       (eroare sigură; `retryable` = trecătoare, o reia cronul)
 *                  → needs-check  (nu știm dacă s-a emis: timeout, 5xx, conexiune căzută,
 *                                  sau `issuing` rămas fără rezultat — NU se reia singură)
 *   none → skipped                (0 lei, rambursată integral, plată de test, dinainte de cutover)
 *
 * - Pornirea e atomică (`issuing`), deci evenimentele repetate, cronul și două
 *   click-uri nu produc două facturi.
 * - Automat (după webhook, cron) doar cu `SMARTBILL_ENABLED=1`; din admin oricând.
 * - `SMARTBILL_DRY_RUN=1` (implicit): factura se construiește și se verifică,
 *   dar nu se emite; plata primește numărul `SIM-<id>`, marcat „simulată”. O
 *   factură simulată nu blochează emiterea reală de mai târziu.
 * - Emiterea reală: doar plăți Stripe live, plătite de la `SMARTBILL_FROM`
 *   (cutover-ul; cele de dinainte au factura de la integrarea SmartBill–Stripe).
 * - După emitere, clientul primește factura PDF pe email (D-29).
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { Order, Payment } from '@/payload-types'

import { invoiceEmail } from './email'
import { emailTestMode } from './email-test-mode'
import { buildInvoiceBody, invoiceBodyTotal, invoiceIssueDate, invoicePlan } from './invoice-body'
import { notifyAdmin, notifyCustomer, orderAdminPath } from './notify'
import { issueSmartBillInvoice, SmartBillError, smartbillDryRun, smartbillEnabled, smartbillInvoicePdf, smartbillSettings } from './smartbill'

export type InvoiceOutcome =
  | { status: 'issued'; series: string; number: string; dryRun: boolean; emailed: boolean }
  | { status: 'skipped'; reason: string }
  | { status: 'failed' | 'needs-check'; error: string }
  | { status: 'not-started'; reason: string }

type Options = {
  /** Din admin: merge și cu emiterea automată oprită. */
  manual?: boolean
  /** Din admin, după verificarea în SmartBill: pornește și o plată „de verificat” sau dinainte de cutover. */
  force?: boolean
}

const MAX_AUTO_ATTEMPTS = 5
/** Un `issuing` mai vechi de atât n-a mai primit rezultat (funcție oprită): devine „de verificat”. */
const STUCK_MINUTES = 15

const lei = (amount: number) => `${new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(amount)} lei`
const orderIdOf = (payment: Payment) => (typeof payment.order === 'object' && payment.order ? payment.order.id : (payment.order as number))

/** Momentul de la care facturăm noi (cutover). Nesetat = nicio plată nu se emite real automat. */
export function smartbillFrom(): Date | null {
  const raw = process.env.SMARTBILL_FROM?.trim()
  if (!raw) return null
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? null : date
}

async function setInvoice(payload: Payload, payment: Payment, status: NonNullable<Payment['invoiceStatus']>, invoice: Partial<NonNullable<Payment['invoice']>>) {
  return (await payload.update({
    collection: 'payments',
    id: payment.id,
    data: { invoiceStatus: status, invoice: { ...(payment.invoice ?? {}), ...invoice } },
    overrideAccess: true,
    depth: 0,
  })) as Payment
}

type Blocker = { reason: string; final: boolean }

/** De ce nu se emite real factura plății. `null` = se poate. `final` = se marchează „fără factură”. */
function realIssueBlocker(payment: Payment, force: boolean): Blocker | null {
  if (!payment.livemode) return { reason: 'Plată de test (Stripe test): nu primește factură reală.', final: true }
  if (payment.amount > 0 && (payment.refundedAmount ?? 0) >= payment.amount) return { reason: 'Plată rambursată integral: nu se emite factură.', final: true }
  if (force) return null
  const from = smartbillFrom()
  if (!from) return { reason: 'SMARTBILL_FROM nu e setat: emiterea reală nu știe de la ce plată începe.', final: false }
  if (new Date(payment.paidAt) < from) {
    return { reason: 'Plată de dinainte de pornirea facturării noastre: factura a emis-o integrarea SmartBill–Stripe.', final: true }
  }
  return null
}

/** Emite factura plății, dacă se poate. Nu aruncă pentru erorile SmartBill; le salvează pe plată. */
export async function issueInvoice(payload: Payload, paymentId: number, options: Options = {}): Promise<InvoiceOutcome> {
  if (!options.manual && !smartbillEnabled()) return { status: 'not-started', reason: 'Emiterea automată e oprită (SMARTBILL_ENABLED).' }

  const payment = (await payload.findByID({ collection: 'payments', id: paymentId, depth: 0, overrideAccess: true })) as Payment
  if (!payment.order) return { status: 'not-started', reason: 'Plata nu mai are comandă.' }
  const order = (await payload.findByID({ collection: 'orders', id: orderIdOf(payment), depth: 0, overrideAccess: true })) as Order
  const dryRun = smartbillDryRun()
  // O factură simulată nu ține locul uneia reale: în emiterea reală se înlocuiește.
  const simulatedOnly = payment.invoiceStatus === 'issued' && Boolean(payment.invoice?.dryRun)
  if (payment.invoiceStatus === 'issued' && !(simulatedOnly && !dryRun)) {
    return { status: 'not-started', reason: `Factura există deja: ${payment.invoice?.series ?? ''} ${payment.invoice?.number ?? ''}${simulatedOnly ? ' (simulată)' : ''}.` }
  }

  if (!dryRun) {
    const blocker = realIssueBlocker(payment, Boolean(options.force))
    if (blocker) {
      // Definitiv (test, rambursată, dinainte de cutover): marcată, ca să nu mai apară în liste.
      if (blocker.final && payment.invoiceStatus === 'none') await setInvoice(payload, payment, 'skipped', { error: blocker.reason })
      return { status: 'not-started', reason: blocker.reason }
    }
  } else if (payment.livemode) {
    payload.logger.warn(`[posta-lunii] SMARTBILL_DRY_RUN activ pentru o plată live (${order.reference}): factura e doar simulată.`)
  }

  const plan = invoicePlan(order, payment)
  if (plan.kind === 'skip') {
    if (payment.invoiceStatus === 'none') await setInvoice(payload, payment, 'skipped', { error: plan.reason })
    return { status: 'skipped', reason: plan.reason }
  }

  // Pornirea atomică: o singură emitere, oricâte evenimente sau click-uri.
  const allowed = options.force ? ['none', 'failed', 'needs-check', 'skipped'] : ['none', 'failed']
  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "payments" SET "invoice_status" = 'issuing', "invoice_attempts" = COALESCE("invoice_attempts", 0) + 1, "updated_at" = now()
    WHERE "id" = ${payment.id} AND (
      "invoice_status"::text IN (${sql.join(allowed.map((s) => sql`${s}`), sql`, `)})
      OR (${!dryRun} AND "invoice_status" = 'issued' AND "invoice_dry_run" = true)
    )
    RETURNING "id"
  `)
  if ((claimed.rows?.length ?? 0) !== 1) {
    const reason = payment.invoiceStatus === 'needs-check' ? 'Plata e „de verificat în SmartBill”: verifică întâi dacă factura există.' : `Factura e deja în lucru (${payment.invoiceStatus}).`
    return { status: 'not-started', reason }
  }
  const attempts = (payment.invoice?.attempts ?? 0) + 1

  const fail = async (status: 'failed' | 'needs-check', error: string, retryable: boolean): Promise<InvoiceOutcome> => {
    await setInvoice(payload, payment, status, { error, retryable, attempts })
    // Adminul află doar ce cere o decizie: „de verificat” și erorile care nu trec singure (D-19).
    if (status === 'needs-check' || !retryable || attempts >= MAX_AUTO_ATTEMPTS) {
      await notifyAdmin(payload, {
        title: status === 'needs-check' ? 'Factură de verificat în SmartBill' : 'Factură neemisă',
        intro:
          status === 'needs-check'
            ? `Nu știm dacă factura plății nr. ${payment.sequence ?? 1} a comenzii ${order.reference} s-a emis. Verifică în SmartBill: dacă există, trece-i numărul în Fișa comenzii; dacă nu, emite-o de acolo.`
            : `Factura plății nr. ${payment.sequence ?? 1} a comenzii ${order.reference} nu s-a putut emite.`,
        rows: [
          ['Comanda', order.reference],
          ['Client', order.name],
          ['Plata', `${lei(payment.amount)}, nr. ${payment.sequence ?? 1}`],
          ['Eroarea', error],
        ],
        adminPath: orderAdminPath(order.id),
      })
    }
    return { status, error }
  }

  if (plan.kind === 'error') return fail('failed', plan.reason, false)

  const { cif, series } = smartbillSettings()
  const body = buildInvoiceBody(order, plan, { cif, series, issueDate: invoiceIssueDate() })
  if (invoiceBodyTotal(body) !== payment.amount) return fail('failed', `Totalul facturii (${invoiceBodyTotal(body)} lei) diferă de suma încasată (${payment.amount} lei).`, false)

  let issued: { series: string; number: string; warning?: string }
  try {
    if (dryRun) {
      issued = { series, number: `SIM-${payment.id}` }
      const lines = body.products.map((p) => ('discountValue' in p ? `${p.name} ${p.discountValue}` : `${p.name} ${p.quantity}×${p.price}`)).join(' + ')
      payload.logger.info(`[posta-lunii] factură SIMULATĂ ${order.reference} plata ${payment.sequence ?? 1}: ${lines} = ${invoiceBodyTotal(body)} lei (${body.client.city || 'fără localitate'}, ${body.client.country})`)
    } else {
      issued = await issueSmartBillInvoice(body)
      // În jurnal imediat: dacă scrierea de mai jos pică, numărul nu se pierde.
      payload.logger.info(`[posta-lunii] factură emisă ${issued.series} ${issued.number} pentru ${order.reference}, plata ${payment.sequence ?? 1} (id ${payment.id})${issued.warning ? `; SmartBill: ${issued.warning}` : ''}`)
    }
  } catch (error) {
    const e = error instanceof SmartBillError ? error : new SmartBillError(error instanceof Error ? error.message : String(error), 'uncertain')
    return fail(e.kind === 'uncertain' ? 'needs-check' : 'failed', e.message, e.kind === 'retryable')
  }

  const data = { series: issued.series, number: issued.number, issuedAt: new Date().toISOString(), error: issued.warning ?? null, retryable: false, dryRun, attempts, emailSentAt: null }
  let saved: Payment
  try {
    saved = await setInvoice(payload, payment, 'issued', data)
  } catch (error) {
    // A doua încercare; dacă pică și ea, plata rămâne `issuing` și cronul o trece la „de verificat”.
    payload.logger.error({ err: error }, `[posta-lunii] factura ${issued.series} ${issued.number} nu s-a salvat pe plata ${payment.id}; reîncerc`)
    saved = await setInvoice(payload, payment, 'issued', data)
  }
  const emailed = await sendInvoiceEmail(payload, saved, order)
  if (!dryRun && (payment.refundedAmount ?? 0) > 0) {
    await notifyAdmin(payload, {
      title: 'Factură emisă pentru o plată rambursată parțial',
      intro: `Factura ${issued.series} ${issued.number} e pe toată suma plății; partea rambursată trebuie stornată în SmartBill.`,
      rows: [
        ['Comanda', order.reference],
        ['Plata', lei(payment.amount)],
        ['Rambursat', lei(payment.refundedAmount ?? 0)],
      ],
      adminPath: orderAdminPath(order.id),
    })
  }
  return { status: 'issued', series: issued.series, number: issued.number, dryRun, emailed }
}

/** Ca `issueInvoice`, dar nu aruncă niciodată: folosită după webhook, unde o factură nu are voie să strice plata. */
export async function issueInvoiceSafely(payload: Payload, paymentId: number): Promise<InvoiceOutcome | { status: 'error'; error: string }> {
  try {
    return await issueInvoice(payload, paymentId)
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] factura plății ${paymentId} nu a putut fi pornită`)
    return { status: 'error', error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Factura există deja în SmartBill (emisă de mână, sau o plată „de verificat”
 * pentru care factura s-a emis totuși): se trece pe plată, fără o nouă emitere.
 * Numărul se verifică descărcând PDF-ul; apoi clientul primește emailul.
 */
export async function recordExistingInvoice(payload: Payload, paymentId: number, rawSeries: string, rawNumber: string): Promise<InvoiceOutcome> {
  const payment = (await payload.findByID({ collection: 'payments', id: paymentId, depth: 0, overrideAccess: true })) as Payment
  if (payment.invoiceStatus === 'issued' && !payment.invoice?.dryRun) return { status: 'not-started', reason: `Plata are deja factura ${payment.invoice?.series} ${payment.invoice?.number}.` }
  if (payment.invoiceStatus === 'issuing') return { status: 'not-started', reason: 'Emiterea e în curs; așteaptă rezultatul.' }
  const series = rawSeries.trim().toUpperCase()
  const number = rawNumber.trim().padStart(4, '0')
  if (!/^[A-Z0-9-]{1,10}$/.test(series) || !/^\d{4,10}$/.test(number)) return { status: 'not-started', reason: 'Seria sau numărul nu sunt valide (ex.: AS și 0074).' }
  try {
    await smartbillInvoicePdf(series, number)
  } catch (error) {
    return { status: 'not-started', reason: `Factura ${series} ${number} nu a fost găsită în SmartBill: ${error instanceof Error ? error.message : String(error)}` }
  }
  const order = (await payload.findByID({ collection: 'orders', id: orderIdOf(payment), depth: 0, overrideAccess: true })) as Order
  const saved = await setInvoice(payload, payment, 'issued', {
    series,
    number,
    issuedAt: new Date().toISOString(),
    error: null,
    retryable: false,
    dryRun: false,
    emailSentAt: null,
  })
  const emailed = await sendInvoiceEmail(payload, saved, order)
  return { status: 'issued', series, number, dryRun: false, emailed }
}

/** Emailul cu factura PDF. Fără PDF (eroare la descărcare) nu pleacă; îl reia cronul. */
export async function sendInvoiceEmail(payload: Payload, payment: Payment, order: Order): Promise<boolean> {
  const series = payment.invoice?.series
  const number = payment.invoice?.number
  if (!series || !number || !order.email) return false
  const email = invoiceEmail({
    name: order.name,
    reference: order.reference,
    line: order.productLine ?? 'posta-lunii',
    kind: payment.kind,
    sequence: payment.sequence,
    amount: payment.amount,
    series,
    number,
  })
  if (payment.invoice?.dryRun) {
    // Pe previzualizare pleacă la căsuța de test, fără PDF, ca textul să poată fi verificat.
    // Nu se marchează trimis: emiterea reală de mai târziu își trimite propriul email.
    if (emailTestMode()) {
      await notifyCustomer(payload, order.email, { ...email, subject: `${email.subject} (factură simulată, fără PDF)` }, `factura simulată ${series} ${number}`)
    } else {
      payload.logger.info(`[posta-lunii] email factură (simulat, netrimis): ${email.subject}`)
    }
    return false
  }
  let pdf: Uint8Array
  try {
    pdf = await smartbillInvoicePdf(series, number)
  } catch (error) {
    payload.logger.warn(`[posta-lunii] PDF-ul facturii ${series} ${number} nu a putut fi descărcat: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  const sent = await notifyCustomer(payload, order.email, email, `factura ${series} ${number}`, [{ filename: `Factura-${series}-${number}.pdf`, content: Buffer.from(pdf) }])
  if (sent) await setInvoice(payload, payment, 'issued', { emailSentAt: new Date().toISOString() })
  return sent
}

/**
 * Cronul de facturi (F3-5), cu un buget de timp sub durata maximă a funcției:
 * 1. `issuing` rămas fără rezultat → „de verificat” + notificare (nu se reia singur);
 * 2. reia erorile trecătoare și plățile rămase fără factură după `SMARTBILL_FROM`
 *    (și facturile simulate, odată cu emiterea reală);
 * 3. retrimite emailurile cu factură nereușite în ultimele 3 zile.
 */
export async function runInvoiceBacklog(payload: Payload, now = new Date(), budgetMs = 240_000) {
  const deadline = Date.now() + budgetMs
  const stuck = await payload.db.drizzle.execute(sql`
    UPDATE "payments" SET "invoice_status" = 'needs-check',
      "invoice_error" = 'Emiterea a început, dar nu s-a încheiat (funcție oprită?). Verifică în SmartBill.', "updated_at" = now()
    WHERE "invoice_status" = 'issuing' AND "updated_at" < now() - make_interval(mins => ${STUCK_MINUTES})
    RETURNING "id"
  `)
  const stuckIds = (stuck.rows ?? []).map((r) => Number((r as { id: number }).id))
  if (stuckIds.length) {
    await notifyAdmin(payload, {
      title: 'Facturi de verificat în SmartBill',
      intro: `${stuckIds.length} plăți au rămas în emitere fără rezultat. Verifică în SmartBill dacă facturile există; lista „Plăți” le arată ca „de verificat”.`,
      rows: [['Plăți (id)', stuckIds.join(', ')]],
      adminPath: '/admin/collections/payments?where[invoiceStatus][equals]=needs-check',
    })
  }

  if (!smartbillEnabled()) return { stuck: stuckIds.length, skipped: 'SMARTBILL_ENABLED nu e 1' }
  const from = smartbillFrom()
  const settled = new Date(now.getTime() - 10 * 60_000).toISOString()

  const or: Array<Record<string, unknown>> = [
    { and: [{ invoiceStatus: { equals: 'failed' } }, { 'invoice.retryable': { equals: true } }, { 'invoice.attempts': { less_than: MAX_AUTO_ATTEMPTS } }] },
  ]
  if (from) {
    const window = [{ paidAt: { greater_than_equal: from.toISOString() } }, { paidAt: { less_than: settled } }]
    or.push({ and: [{ invoiceStatus: { equals: 'none' } }, ...window] })
    if (!smartbillDryRun()) or.push({ and: [{ invoiceStatus: { equals: 'issued' } }, { 'invoice.dryRun': { equals: true } }, ...window] })
  }
  const pending = await payload.find({ collection: 'payments', where: { or } as never, limit: 25, depth: 0, overrideAccess: true, sort: 'paidAt' })
  const results: Array<{ payment: number; status: string }> = []
  for (const payment of pending.docs) {
    if (Date.now() > deadline) break
    const outcome = await issueInvoiceSafely(payload, payment.id)
    results.push({ payment: payment.id, status: outcome.status })
  }

  const unsent = await payload.find({
    collection: 'payments',
    where: {
      and: [
        { invoiceStatus: { equals: 'issued' } },
        { 'invoice.dryRun': { not_equals: true } },
        { 'invoice.emailSentAt': { exists: false } },
        { 'invoice.issuedAt': { greater_than: new Date(now.getTime() - 3 * 86_400_000).toISOString() } },
      ],
    },
    limit: 25,
    depth: 0,
    overrideAccess: true,
  })
  let emailed = 0
  for (const payment of unsent.docs) {
    if (Date.now() > deadline) break
    try {
      const order = (await payload.findByID({ collection: 'orders', id: orderIdOf(payment), depth: 0, overrideAccess: true })) as Order
      if (await sendInvoiceEmail(payload, payment, order)) emailed++
    } catch (error) {
      payload.logger.error({ err: error }, `[posta-lunii] emailul facturii plății ${payment.id} nu a putut fi retrimis`)
    }
  }
  return { stuck: stuckIds.length, invoices: results, emailsRetried: unsent.docs.length, emailed }
}
