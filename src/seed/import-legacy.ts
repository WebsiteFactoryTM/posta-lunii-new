/**
 * Importul comenzilor de dinainte de site (F1-6). Citește exportul Stripe
 * (`node scripts/stripe-export.mjs <dosar>`) și completează baza. Nu scrie
 * nimic în Stripe (D-24) și nu trimite emailuri.
 *
 * - Comanda: cele lipsă (de dinainte de 16.10 sau create manual în Stripe) se
 *   creează cu sursa „Import”. Pe toate: clientul, prima ediție, numărul de
 *   plicuri, suma lunară, starea abonamentului.
 * - Plățile, o dată per cheie (aceeași ca în webhook). Cele noi sunt marcate
 *   „Nu se emite”: facturile lor le-a emis integrarea SmartBill–Stripe.
 *   Excepție: plățile de după `SMARTBILL_FROM` (integrarea oprită) rămân de facturat de site.
 * - Rambursările.
 * - Plicurile plătite. Edițiile până la `ULTIMA_EDITIE_TRIMISA` inclusiv sunt
 *   „Expediat” (implicit: ediția dinaintea celei care se pregătește). Restul sunt
 *   „De expediat”, iar ale plăților rambursate integral sunt „Anulat”.
 *
 * Idempotent: a doua rulare nu mai schimbă nimic. Fără `APPLY=1` doar afișează ce
 * ar face, cu adresele mascate. Pe altă bază decât ramura dev, `APPLY=1` cere și
 * `PRODUCTIE=da` (acordul proprietarei).
 *
 * Rulează: `EXPORT=<dosar> pnpm payload run src/seed/import-legacy.ts` (apoi cu `APPLY=1`).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { getPayload, type Where } from 'payload'
import config from '@payload-config'

import { refreshCustomerTypes } from '@/lib/customer-type'
import { editionOf, firstEditionFor, isEdition } from '@/lib/editions'
import { smartbillFrom } from '@/lib/invoicing'
import {
  defaultLastSent,
  importedEnvelopeStatus,
  legacyPurchases,
  paidEnvelopes,
  paymentOfEnvelope,
  refundedFully,
  type ExportAddress,
  type LegacyPurchase,
  type StripeExport,
} from '@/lib/legacy-import'
import { newOrderReference } from '@/lib/orders'
import { ENVELOPES } from '@/lib/pricing'
import { ensureShipments, findPaymentByKey, recordPayment, shipmentKey, upsertCustomer } from '@/lib/records'
import { statusOf } from '@/lib/subscription-status'
import type { Order, Payment } from '@/payload-types'

const payload = await getPayload({ config })
/** Momentul opririi integrării SmartBill–Stripe: plățile de după el le facturăm noi. */
const invoicingFrom = smartbillFrom()
let toInvoice = 0
const apply = process.env.APPLY === '1'
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
const dev = host.startsWith('ep-curly-breeze-b1vghpvf')
if (apply && !dev && process.env.PRODUCTIE !== 'da') throw new Error(`Refuz: baza nu e ramura dev (${host}). Pentru producție: APPLY=1 PRODUCTIE=da.`)

const dir = process.env.EXPORT
if (!dir) throw new Error('Lipsește EXPORT=<dosarul exportului Stripe> (node scripts/stripe-export.mjs <dosar>).')
const read = <T>(name: string): T => JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as T
const data: StripeExport = {
  sessions: read('sessions'),
  subscriptions: read('subscriptions'),
  invoices: read('invoices'),
  invoicePayments: read('invoice-payments'),
  refunds: read('refunds'),
  customers: read('customers'),
}

const currentEdition = firstEditionFor(new Date())
const lastSent = process.env.ULTIMA_EDITIE_TRIMISA || defaultLastSent(currentEdition)
if (!isEdition(lastSent)) throw new Error(`ULTIMA_EDITIE_TRIMISA invalidă: ${lastSent} (AAAA-LL)`)

const INVOICED_ELSEWHERE = 'Plată de dinainte de site: factura a emis-o integrarea SmartBill–Stripe.'
const FINAL = new Set(['canceled', 'completed'])
const mask = (email: string | null) => (email ? email.replace(/^(.{2}).*@/, '$1…@') : '(fără email)')
const totals = { orders: 0, ordersCreated: 0, payments: 0, refunds: 0, sent: 0, pending: 0, canceled: 0 }
const warnings: string[] = []

const findOrder = async (purchase: LegacyPurchase) => {
  const where: Where = purchase.sessionId ? { stripeSessionId: { equals: purchase.sessionId } } : { stripeSubscriptionId: { equals: purchase.subscription?.id ?? '' } }
  const found = await payload.find({ collection: 'orders', where, limit: 1, depth: 0, overrideAccess: true })
  return (found.docs[0] as Order | undefined) ?? null
}

/** Starea abonamentului din Stripe; încheiat (nu anulat) dacă s-au plătit toate plicurile. */
const subscriptionStatus = (purchase: LegacyPurchase, total: number): Order['subscriptionStatus'] => {
  if (!purchase.subscription) return undefined
  const status = statusOf(purchase.subscription)
  return status === 'canceled' && purchase.payments.length >= total ? 'completed' : status
}

const shippingText = (name: string | null, address: ExportAddress | null) => {
  if (!address) return null
  const cityLine = [address.postal_code, address.city].filter(Boolean).join(' ')
  return [name, address.line1, address.line2, cityLine, address.state, address.country === 'RO' ? 'România' : address.country].filter(Boolean).join('\n') || null
}

async function createOrder(purchase: LegacyPurchase, firstEdition: string, total: number): Promise<Order> {
  const address = purchase.address
  const country = address?.country || 'RO'
  const initial = purchase.payments[0]
  const unit = purchase.unitAmount != null ? purchase.unitAmount / 100 : (initial?.amount ?? 0)
  const doc = await payload.create({
    collection: 'orders',
    overrideAccess: true,
    depth: 0,
    data: {
      reference: newOrderReference(purchase.line, purchase.createdAt),
      status: 'new',
      productLine: purchase.line,
      variant: purchase.variant,
      amount: initial?.amount ?? unit,
      currency: (initial?.currency ?? 'ron').toUpperCase(),
      name: purchase.shippingName ?? purchase.name ?? undefined,
      email: purchase.email ?? undefined,
      phone: purchase.phone ?? undefined,
      shippingAddress: shippingText(purchase.shippingName ?? purchase.name, address) ?? undefined,
      stripeSessionId: purchase.sessionId ?? undefined,
      stripeCustomerId: purchase.stripeCustomerId ?? undefined,
      stripeSubscriptionId: purchase.subscription?.id ?? undefined,
      livemode: true,
      source: 'import',
      paymentStatus: 'paid',
      deliveryMethod: country === 'RO' ? 'posta-romana' : 'posta-international',
      delivery: {
        country,
        county: address?.state ?? undefined,
        city: address?.city ?? undefined,
        postalCode: address?.postal_code ?? undefined,
        street: address?.line1 ?? undefined,
        details: address?.line2 ?? undefined,
      },
      planAmount: unit,
      shippingAmount: 0,
      monthlyAmount: purchase.variant === 'anual-recurent' ? unit : undefined,
      envelopesTotal: total,
      firstEdition,
      subscriptionStatus: subscriptionStatus(purchase, total),
      // Comanda veche: confirmarea a plecat la vremea ei (sau deloc); webhook-ul nu o mai trimite.
      emailsClaimedAt: new Date().toISOString(),
      notes: 'Importată din Stripe (F1-6): comandă de dinainte de site.',
    },
  })
  return doc as Order
}

const purchases = legacyPurchases(data)
console.log(`${purchases.length} achiziții în export · ediția care se pregătește: ${currentEdition} · trimise până la: ${lastSent}${apply ? '' : ' · SIMULARE (fără APPLY=1 nu se scrie nimic)'}`)

for (const purchase of purchases) {
  const label = `${purchase.createdAt.toISOString().slice(0, 10)} ${mask(purchase.email)} ${purchase.line}/${purchase.variant}`
  if (!purchase.email) {
    warnings.push(`${label}: fără email, sărită`)
    continue
  }
  let order = await findOrder(purchase)
  if (order && (order.variant !== purchase.variant || order.productLine !== purchase.line)) {
    warnings.push(`${label}: comanda ${order.reference} are ${order.productLine}/${order.variant}; sărită, de verificat`)
    continue
  }
  const total = order?.envelopesTotal || ENVELOPES[purchase.variant]
  const firstEdition = order?.firstEdition || firstEditionFor(purchase.createdAt)
  const sequences = paidEnvelopes(purchase.variant, purchase.payments.length, total)
  const status = subscriptionStatus(purchase, total)

  // Ce lipsește: plățile după cheie, plicurile după (comandă, număr).
  const missingPayments: typeof purchase.payments = []
  const refunds: typeof purchase.payments = []
  for (const payment of purchase.payments) {
    const saved = await findPaymentByKey(payload, payment.key)
    if (!saved) missingPayments.push(payment)
    if (payment.refunded > (saved?.refundedAmount ?? 0)) refunds.push(payment)
  }
  const existingShipments = order
    ? new Set(
        (
          await payload.find({ collection: 'shipments', where: { key: { in: sequences.map((sequence) => shipmentKey(order!.id, sequence)) } }, limit: sequences.length, depth: 0, overrideAccess: true })
        ).docs.map((shipment) => shipment.sequence),
      )
    : new Set<number>()
  const newEnvelopes = sequences
    .filter((sequence) => !existingShipments.has(sequence))
    .map((sequence) => ({ sequence, status: importedEnvelopeStatus(editionOf(firstEdition, sequence), lastSent, refundedFully(paymentOfEnvelope(purchase, sequence))) }))

  const parts = [
    order ? order.reference : 'comandă NOUĂ',
    `plăți ${purchase.payments.length - missingPayments.length}+${missingPayments.length}`,
    `plicuri ${existingShipments.size}+${newEnvelopes.length}${newEnvelopes.length ? ` (${summarize(newEnvelopes.map((e) => e.status))})` : ''}`,
    status ? `abonament ${status}` : null,
    refunds.length ? `rambursări ${refunds.length}` : null,
  ]
  console.log(`  ${label} → ${parts.filter(Boolean).join(' · ')}`)

  totals.payments += missingPayments.length
  totals.refunds += refunds.length
  for (const envelope of newEnvelopes) totals[envelope.status]++
  if (!order) totals.ordersCreated++
  if (!apply) continue

  // --- Scrierile (APPLY=1) ---
  if (!order) order = await createOrder(purchase, firstEdition, total)
  const customer = await upsertCustomer(payload, {
    email: purchase.email,
    name: purchase.name,
    phone: purchase.phone,
    country: purchase.address?.country,
    stripeCustomerId: purchase.stripeCustomerId,
  })

  const patch: Partial<Order> = {}
  if (!order.customer) patch.customer = customer.id
  if (!order.firstEdition) patch.firstEdition = firstEdition
  if (!order.envelopesTotal) patch.envelopesTotal = total
  if (!order.stripeCustomerId && purchase.stripeCustomerId) patch.stripeCustomerId = purchase.stripeCustomerId
  if (order.shippingAmount == null) patch.shippingAmount = 0
  if (order.planAmount == null && purchase.unitAmount != null) patch.planAmount = purchase.unitAmount / 100
  if (purchase.variant === 'anual-recurent' && order.monthlyAmount == null && purchase.unitAmount != null) patch.monthlyAmount = purchase.unitAmount / 100
  if (status && status !== order.subscriptionStatus && !FINAL.has(order.subscriptionStatus ?? '')) patch.subscriptionStatus = status
  if (refundedFully(purchase.payments.find((payment) => payment.kind === 'initial')) && order.paymentStatus === 'paid') patch.paymentStatus = 'refunded'
  if (Object.keys(patch).length) {
    order = (await payload.update({ collection: 'orders', id: order.id, data: patch, overrideAccess: true, depth: 0 })) as Order
    totals.orders++
  }

  const payments = new Map<number, Payment>()
  for (const item of purchase.payments) {
    const recorded = await recordPayment(payload, {
      order,
      stripeKey: item.key,
      stripeInvoiceId: item.invoiceId,
      stripePaymentIntentId: item.paymentIntentId,
      amount: item.amount,
      currency: item.currency,
      paidAt: item.paidAt,
      kind: item.kind,
      livemode: true,
      sequence: item.sequence,
    })
    let payment = recorded.payment
    // Plățile de după oprirea integrării SmartBill–Stripe (`SMARTBILL_FROM`) nu au factură de nicăieri:
    // rămân „de emis”, iar cronul de facturi (sau adminul) le emite pe seria noastră.
    const invoicedElsewhere = !invoicingFrom || new Date(item.paidAt) < invoicingFrom
    if (recorded.created && !invoicedElsewhere) toInvoice++
    if (recorded.created && payment.invoiceStatus === 'none' && invoicedElsewhere) {
      payment = (await payload.update({ collection: 'payments', id: payment.id, data: { invoiceStatus: 'skipped', invoice: { ...payment.invoice, error: INVOICED_ELSEWHERE } }, overrideAccess: true, depth: 0 })) as Payment
    }
    if (item.refunded > (payment.refundedAmount ?? 0)) {
      payment = (await payload.update({ collection: 'payments', id: payment.id, data: { refundedAmount: item.refunded, refundedAt: item.refundedAt?.toISOString() }, overrideAccess: true, depth: 0 })) as Payment
    }
    payments.set(item.sequence, payment)
  }

  for (const envelope of newEnvelopes) {
    const source = paymentOfEnvelope(purchase, envelope.sequence)
    const payment = source ? (payments.get(source.sequence) ?? null) : null
    const [shipment] = await ensureShipments(payload, order, [envelope.sequence], payment)
    if (shipment && shipment.status === 'pending' && envelope.status !== 'pending') {
      await payload.update({ collection: 'shipments', id: shipment.id, data: { status: envelope.status }, overrideAccess: true, depth: 0 })
    }
  }
}

function summarize(values: string[]) {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].map(([value, count]) => `${count} ${value}`).join(', ')
}

console.log(
  `\n${apply ? 'Scris' : 'De scris'}: ${totals.ordersCreated} comenzi noi, ${apply ? `${totals.orders} comenzi completate, ` : ''}${totals.payments} plăți, ${totals.refunds} rambursări, plicuri: ${totals.sent} expediate, ${totals.pending} de expediat, ${totals.canceled} anulate.`,
)
for (const warning of warnings) console.log(`ATENȚIE ${warning}`)
console.log(invoicingFrom ? `Facturare: plățile de la ${invoicingFrom.toISOString()} încoace rămân de facturat de site${apply ? ` (${toInvoice} din import)` : ''}; cele de dinainte sunt „Nu se emite”.` : 'Facturare: SMARTBILL_FROM nu e setat, toate plățile importate sunt „Nu se emite”.')
// Tipul clienților (Abonat / Neabonat) după comenzile și plicurile importate.
if (apply) console.log(`Tipul clientului actualizat la ${await refreshCustomerTypes(payload)} clienți.`)
process.exit(0)
