import { sql } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import type Stripe from 'stripe'

import type { Order, Payment } from '@/payload-types'

import { editionLabel, editionOf } from './editions'
import { subscriptionCompletedEmail } from './email'
import { notifyAdmin, notifyCustomer, orderAdminPath } from './notify'
import { countPayments, ensureShipments, findPaymentByKey, orderFirstEdition, recordPayment } from './records'
import { reminderDueForPayment, sendRenewalReminder } from './renewal'
import { hasStripeKey, stripeApi } from './stripe-api'

/**
 * Evenimentele Stripe de după prima plată: plățile lunare ale abonamentelor,
 * plățile eșuate, anulările, încheierea abonamentului, rambursările.
 *
 * ## Două forme ale aceluiași obiect
 *
 * Forma evenimentelor depinde de versiunea de API a endpoint-ului de webhook,
 * setată în Stripe, nu de SDK. Din versiunile 2025 încoace, abonamentul unei
 * facturi stă în `invoice.parent.subscription_details.subscription`, iar plata
 * în `invoice.payments`; înainte stăteau în `invoice.subscription` și
 * `invoice.payment_intent`. Funcțiile de mai jos le citesc pe amândouă.
 *
 * ## Ce nu se face aici
 *
 * Prima plată se înregistrează din `checkout.session.completed` (vezi
 * `orders.ts`), care are tot ce trebuie: adresa, varianta, acordul de marketing.
 * De aceea `invoice.paid` cu `billing_reason: subscription_create` se ignoră —
 * altfel prima plată a unui abonament ar fi înregistrată de două ori.
 * Nimic de aici nu trimite Purchase la Meta: reînnoirile nu sunt conversii.
 */

type LegacyInvoice = Stripe.Invoice & {
  subscription?: string | Stripe.Subscription | null
  payment_intent?: string | Stripe.PaymentIntent | null
}

type LegacySubscription = Stripe.Subscription & { current_period_end?: number }

const idOf = (value: string | { id: string } | null | undefined) =>
  value == null ? null : typeof value === 'string' ? value : value.id

export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const legacy = invoice as LegacyInvoice
  return idOf(invoice.parent?.subscription_details?.subscription ?? legacy.subscription)
}

function invoiceSubscriptionMetadata(invoice: Stripe.Invoice): Record<string, string> {
  return invoice.parent?.subscription_details?.metadata ?? {}
}

export function invoicePaymentIntentId(invoice: Stripe.Invoice): string | null {
  const legacy = idOf((invoice as LegacyInvoice).payment_intent)
  if (legacy) return legacy
  const payment = invoice.payments?.data?.find((item) => item.payment?.type === 'payment_intent')
  return idOf(payment?.payment?.payment_intent)
}

/** Sfârșitul perioadei plătite: pe abonament (API vechi) sau pe articolele lui (API nou). */
export function periodEnd(subscription: Stripe.Subscription): Date | null {
  const legacy = (subscription as LegacySubscription).current_period_end
  const fromItems = subscription.items?.data?.map((item) => item.current_period_end).filter(Boolean) as number[] | undefined
  const end = legacy ?? (fromItems?.length ? Math.max(...fromItems) : null)
  return end ? new Date(end * 1000) : null
}

const formatDate = (date: Date | null) =>
  date ? new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeZone: 'Europe/Bucharest' }).format(date) : null

const lei = (amount: number) => `${new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(amount)} lei`

/** Comanda unui abonament: după ID-ul abonamentului, apoi după `metadata.orderId` (comenzile de pe site). */
async function orderForSubscription(payload: Payload, subscriptionId: string | null, metadata: Record<string, string> = {}) {
  if (subscriptionId) {
    const bySubscription = await payload.find({
      collection: 'orders',
      where: { stripeSubscriptionId: { equals: subscriptionId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (bySubscription.docs[0]) return bySubscription.docs[0] as Order
  }
  const orderId = Number(metadata.orderId)
  if (Number.isInteger(orderId) && orderId > 0) {
    const byId = (await payload.findByID({ collection: 'orders', id: orderId, depth: 0, overrideAccess: true, disableErrors: true })) as Order | null
    // Contul Stripe e comun: `orderId` singur nu ajunge, referința trebuie să fie a comenzii.
    if (byId && metadata.reference === byId.reference) return byId
  }
  return null
}

const customerRows = (order: Order): Array<[string, string | null | undefined]> => [
  ['Comanda', order.reference],
  ['Client', order.name],
  ['Email', order.email],
  ['Telefon', order.phone],
]

export type EventResult = Record<string, unknown>

// ---------------------------------------------------------------------------
// invoice.paid — plata lunară a abonamentului
// ---------------------------------------------------------------------------

export async function handleInvoicePaid(invoice: Stripe.Invoice): Promise<EventResult> {
  const subscriptionId = invoiceSubscriptionId(invoice)
  if (!subscriptionId) return { ignored: 'not a subscription invoice' }
  if (invoice.billing_reason !== 'subscription_cycle') return { ignored: `billing_reason ${invoice.billing_reason}` }

  const payload = await getPayload({ config })
  const order = await orderForSubscription(payload, subscriptionId, invoiceSubscriptionMetadata(invoice))
  if (!order) {
    payload.logger.warn(`[posta-lunii] invoice.paid ${invoice.id}: abonamentul ${subscriptionId} nu are comandă (rulează importul)`)
    return { ignored: 'unknown subscription' }
  }

  const paidAt = invoice.status_transitions?.paid_at ?? invoice.created
  // Numărul plății din Stripe (a câta factură plătită a abonamentului e aceasta), nu din
  // plățile salvate: comenzile vechi n-au toate plățile în baza de date, iar două plăți
  // procesate simultan ar primi același număr.
  const position = await invoicePosition(payload, subscriptionId, invoice)
  const { payment, created } = await recordPayment(payload, {
    order,
    stripeKey: invoice.id!,
    stripeInvoiceId: invoice.id,
    stripePaymentIntentId: invoicePaymentIntentId(invoice),
    amount: invoice.amount_paid / 100,
    currency: invoice.currency,
    paidAt: new Date(paidAt * 1000),
    kind: 'renewal',
    livemode: invoice.livemode,
    sequence: position,
  })

  // Plicul acestei plăți. Și la o reîncercare (plata exista deja), ca să nu rămână fără plic.
  // Peste numărul de plicuri al comenzii (o plată în plus, după o oprire ratată) nu se creează plic.
  const sequence = payment.sequence ?? 1
  const envelopes = order.envelopesTotal || SUBSCRIPTION_PAYMENTS
  if (sequence <= envelopes) await ensureShipments(payload, order, [sequence], payment)

  if (order.subscriptionStatus === 'past_due') {
    await payload.update({ collection: 'orders', id: order.id, data: { subscriptionStatus: 'active' }, overrideAccess: true, depth: 0 })
  }
  const current: Order = { ...order, subscriptionStatus: order.subscriptionStatus === 'past_due' ? 'active' : order.subscriptionStatus }

  const made = Math.max(await paymentsMade(payload, order.id, subscriptionId), sequence)
  if (sequence > envelopes) {
    await notifyAdmin(payload, {
      title: `Plată peste cele ${envelopes} luni`,
      intro: `Abonamentul ${order.reference} a încasat plata nr. ${sequence}, deși are ${envelopes} plicuri. Verifică abonamentul în Stripe și rambursează plata dacă e cazul.`,
      rows: [...customerRows(order), ['Suma', lei(invoice.amount_paid / 100)]],
      adminPath: orderAdminPath(order.id),
    })
  }
  // Oprirea după ultimul plic: 12 plăți, sau mai multe dacă clientul a prelungit din cont (F4-6).
  let stop: string | undefined
  if (made >= envelopes) {
    try {
      stop = await stopAfterLastPayment(payload, order, subscriptionId, made, invoice.id!)
    } catch (error) {
      // Oprirea ratată ar însemna o plată în plus luna viitoare: adminul trebuie să afle acum.
      await notifyAdmin(payload, {
        title: `Abonamentul nu s-a putut opri după ${envelopes} plăți`,
        intro: `Oprirea abonamentului ${order.reference} în Stripe a eșuat; Stripe reîncearcă evenimentul. Dacă problema continuă, oprește abonamentul din Stripe.`,
        rows: [...customerRows(order), ['Eroarea', error instanceof Error ? error.message : String(error)]],
        adminPath: orderAdminPath(order.id),
      })
      throw error
    }
  }

  // Cu o lună înainte de final: emailul „Urmează ultimul tău plic”, o singură dată (D-23).
  const reminder = reminderDueForPayment(current, sequence) ? await sendRenewalReminder(payload, current) : undefined

  return {
    payment: created ? 'created' : 'exists',
    paymentId: payment.id,
    sequence,
    payments: made,
    edition: editionOf(orderFirstEdition(order), sequence),
    ...(stop ? { stop } : {}),
    ...(reminder !== undefined ? { reminder } : {}),
  }
}

/** Facturile plătite ale abonamentului care contează ca plăți (prima, inclusiv 0 lei, și cele lunare), în ordine. */
async function paidSubscriptionInvoices(subscriptionId: string): Promise<Array<{ id: string; created: number }>> {
  const invoices = await stripeApi().invoices.list({ subscription: subscriptionId, status: 'paid', limit: 100 })
  return invoices.data
    .filter((invoice) => invoice.billing_reason === 'subscription_create' || invoice.billing_reason === 'subscription_cycle')
    .map((invoice) => ({ id: invoice.id!, created: invoice.created }))
    .sort((a, b) => a.created - b.created)
}

/** A câta plată a abonamentului e factura dată; `null` dacă Stripe nu răspunde (se numără local). */
async function invoicePosition(payload: Payload, subscriptionId: string, invoice: Stripe.Invoice): Promise<number | null> {
  if (!hasStripeKey()) return null
  try {
    const paid = await paidSubscriptionInvoices(subscriptionId)
    const index = paid.findIndex((item) => item.id === invoice.id)
    return index >= 0 ? index + 1 : paid.filter((item) => item.created < invoice.created).length + 1
  } catch (error) {
    payload.logger.warn(`[posta-lunii] numărul plății ${invoice.id} nu a putut fi aflat din Stripe: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/**
 * Câte plăți are abonamentul: cele numărate de Stripe (facturile plătite,
 * inclusiv una de 0 lei cu prima lună gratuită) sau cele din baza de date,
 * oricare e mai mare. Abonamentele vechi au în baza de date doar prima plată
 * până la import (F1-6), deci aici contează numărul din Stripe.
 */
export async function paymentsMade(payload: Payload, orderId: number, subscriptionId: string): Promise<number> {
  const local = await countPayments(payload, orderId)
  if (!hasStripeKey()) return local
  try {
    return Math.max(local, (await paidSubscriptionInvoices(subscriptionId)).length)
  } catch (error) {
    payload.logger.warn(`[posta-lunii] plățile abonamentului ${subscriptionId} nu au putut fi numărate în Stripe: ${error instanceof Error ? error.message : String(error)}`)
    return local
  }
}

/** Stările din care abonamentul nu mai revine: evenimentele întârziate nu le schimbă. */
const FINAL_STATUSES = new Set(['canceled', 'completed'])

/**
 * După a 12-a plată, abonamentul se oprește la sfârșitul lunii plătite (D-23):
 * Checkout nu acceptă `cancel_at`, deci oprirea o pune webhook-ul. Se aplică
 * tuturor abonamentelor, și celor vechi din Payment Links (decizie 13.12,
 * singura scriere pe abonamentele existente, vezi D-24). Clientul primește un
 * email când abonamentul se încheie (`handleSubscriptionDeleted`).
 */
async function stopAfterLastPayment(payload: Payload, order: Order, subscriptionId: string, made: number, invoiceId: string): Promise<string> {
  if (!hasStripeKey()) return 'skipped: no Stripe key'
  const subscription = await stripeApi().subscriptions.retrieve(subscriptionId)
  if (subscription.cancel_at_period_end || subscription.status === 'canceled') return 'already stopping'
  // Câteva abonamente vechi au deja o dată de oprire pusă manual în Stripe.
  if (subscription.cancel_at) return 'already scheduled (cancel_at)'
  // Cheia include factura: aceeași plată retrimisă nu repetă cererea, dar o oprire nouă
  // (după o reactivare în aceeași zi) nu primește răspunsul vechi, fără efect, din cache-ul Stripe.
  await stripeApi().subscriptions.update(subscriptionId, { cancel_at_period_end: true }, { idempotencyKey: `stop-after-12-${subscriptionId}-${invoiceId}` })
  payload.logger.info(`[posta-lunii] abonamentul ${order.reference} (${subscriptionId}) se oprește după ${made} plăți`)
  return 'cancel_at_period_end'
}

// ---------------------------------------------------------------------------
// invoice.payment_failed — plata lunară n-a trecut
// ---------------------------------------------------------------------------

export async function handleInvoicePaymentFailed(invoice: Stripe.Invoice): Promise<EventResult> {
  const subscriptionId = invoiceSubscriptionId(invoice)
  if (!subscriptionId) return { ignored: 'not a subscription invoice' }

  const payload = await getPayload({ config })
  const order = await orderForSubscription(payload, subscriptionId, invoiceSubscriptionMetadata(invoice))
  if (!order) return { ignored: 'unknown subscription' }

  // Evenimentele Stripe pot sosi în altă ordine: un abonament deja oprit nu redevine „restant”.
  if (FINAL_STATUSES.has(order.subscriptionStatus ?? '')) return { order: order.reference, ignored: `subscription already ${order.subscriptionStatus}` }
  if (order.subscriptionStatus !== 'past_due') {
    await payload.update({ collection: 'orders', id: order.id, data: { subscriptionStatus: 'past_due' }, overrideAccess: true, depth: 0 })
  }

  // Stripe reîncearcă de câteva ori; anunțăm prima încercare și ultima.
  const nextAttempt = invoice.next_payment_attempt ? new Date(invoice.next_payment_attempt * 1000) : null
  const firstOrLast = invoice.attempt_count <= 1 || !nextAttempt
  if (firstOrLast) {
    await notifyAdmin(payload, {
      title: nextAttempt ? 'Plată lunară eșuată' : 'Plată lunară eșuată definitiv',
      intro: nextAttempt
        ? `Plata lunară a abonamentului ${order.reference} nu a trecut. Stripe reîncearcă automat.`
        : `Plata lunară a abonamentului ${order.reference} nu a trecut nici după reîncercări.`,
      rows: [
        ...customerRows(order),
        ['Suma', lei(invoice.amount_due / 100)],
        ['Încercarea', String(invoice.attempt_count)],
        ['Următoarea încercare', formatDate(nextAttempt) ?? 'nu mai urmează'],
      ],
      adminPath: orderAdminPath(order.id),
    })
  }
  return { order: order.reference, attempt: invoice.attempt_count, notified: firstOrLast }
}

// ---------------------------------------------------------------------------
// customer.subscription.updated / deleted
// ---------------------------------------------------------------------------

type SubscriptionStatus = NonNullable<Order['subscriptionStatus']>

function statusOf(subscription: Stripe.Subscription): SubscriptionStatus {
  if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') return 'canceled'
  if (subscription.status === 'past_due' || subscription.status === 'unpaid') return 'past_due'
  // `cancel_at`: o dată de oprire (unele abonamente vechi au una pusă manual, după a 12-a plată).
  if (subscription.cancel_at_period_end || subscription.cancel_at) return 'canceling'
  return 'active'
}

async function currentSubscription(payload: Payload, event: Stripe.Subscription): Promise<Stripe.Subscription> {
  if (!hasStripeKey()) return event
  try {
    return await stripeApi().subscriptions.retrieve(event.id)
  } catch (error) {
    payload.logger.warn(`[posta-lunii] abonamentul ${event.id} nu a putut fi citit din Stripe; folosesc datele evenimentului: ${error instanceof Error ? error.message : String(error)}`)
    return event
  }
}

/** O dată de oprire pusă la ~12 luni de la început: încheierea planificată, nu o anulare. */
// Doar o dată pusă manual (`cancel_at` fără `cancel_at_period_end`): o anulare obișnuită din luna 13+
// a unui abonament prelungit are și ea `cancel_at` departe de început, dar e o anulare.
const plannedEnd = (subscription: Stripe.Subscription) =>
  Boolean(!subscription.cancel_at_period_end && subscription.cancel_at && subscription.start_date && subscription.cancel_at - subscription.start_date >= 330 * 86_400)

export async function handleSubscriptionUpdated(event: Stripe.Subscription): Promise<EventResult> {
  const payload = await getPayload({ config })
  const order = await orderForSubscription(payload, event.id, event.metadata)
  if (!order) return { ignored: 'unknown subscription' }
  if (FINAL_STATUSES.has(order.subscriptionStatus ?? '')) return { order: order.reference, ignored: `subscription already ${order.subscriptionStatus}` }

  // Evenimentele pot sosi în altă ordine: starea se ia din Stripe acum, nu din instantaneul
  // evenimentului. Dacă Stripe nu răspunde, rămâne instantaneul (comportamentul de dinainte).
  const subscription = await currentSubscription(payload, event)
  const next = statusOf(subscription)
  const previous = order.subscriptionStatus
  if (next === previous) return { order: order.reference, status: next, changed: false }
  // Ștergerea are handlerul ei (cu emailurile); aici nu se trece în „anulat”.
  if (next === 'canceled') return { order: order.reference, status: next, changed: false, reason: 'left to subscription.deleted' }

  await payload.update({ collection: 'orders', id: order.id, data: { subscriptionStatus: next }, overrideAccess: true, depth: 0 })

  if (next === 'canceling') {
    // Oprirea după a 12-a plată (pusă de webhook) nu e o anulare: nu deranjăm administratorul.
    if ((await paymentsMade(payload, order.id, subscription.id)) >= (order.envelopesTotal || SUBSCRIPTION_PAYMENTS)) return { order: order.reference, status: next, changed: true, reason: 'completed all payments' }
    if (plannedEnd(subscription)) return { order: order.reference, status: next, changed: true, reason: 'planned end date (cancel_at)' }
    await notifyAdmin(payload, {
      title: 'Abonament anulat',
      intro: `Abonamentul ${order.reference} a fost anulat și se oprește la sfârșitul perioadei plătite.`,
      rows: [...customerRows(order), ['Se oprește la', formatDate(periodEnd(subscription))]],
      adminPath: orderAdminPath(order.id),
    })
  } else if (previous === 'canceling' && next === 'active') {
    await notifyAdmin(payload, {
      title: 'Abonament reactivat',
      intro: `Anularea abonamentului ${order.reference} a fost retrasă; abonamentul continuă.`,
      rows: customerRows(order),
      adminPath: orderAdminPath(order.id),
    })
  }
  return { order: order.reference, status: next, changed: true }
}

/** Câte plăți are un abonament complet. */
export const SUBSCRIPTION_PAYMENTS = 12

export async function handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<EventResult> {
  const payload = await getPayload({ config })
  const order = await orderForSubscription(payload, subscription.id, subscription.metadata)
  if (!order) return { ignored: 'unknown subscription' }

  const payments = await paymentsMade(payload, order.id, subscription.id)
  // Încheiat = toate plățile comenzii (12, sau mai multe după o prelungire din cont).
  const completed = payments >= (order.envelopesTotal || SUBSCRIPTION_PAYMENTS)
  const status: SubscriptionStatus = completed ? 'completed' : 'canceled'

  // Trecerea în starea finală, atomic: la livrări repetate sau simultane emailurile pleacă o dată.
  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "subscription_status" = ${status}, "updated_at" = now()
    WHERE "id" = ${order.id} AND ("subscription_status" IS NULL OR "subscription_status" NOT IN ('canceled', 'completed'))
    RETURNING "id"
  `)
  if ((claimed.rows?.length ?? 0) !== 1) return { order: order.reference, status: order.subscriptionStatus, changed: false }

  const lastEdition = payments ? editionLabel(editionOf(orderFirstEdition(order), payments)) : null
  const customerEmailed = completed
    ? await notifyCustomer(
        payload,
        order.email,
        subscriptionCompletedEmail({ name: order.name, reference: order.reference, line: order.productLine ?? 'posta-lunii', payments, lastEdition }),
        'abonament încheiat',
      )
    : false
  await notifyAdmin(payload, {
    title: completed ? `Abonament încheiat (${payments} luni)` : 'Abonament oprit',
    intro: completed
      ? `Abonamentul ${order.reference} s-a încheiat după ${payments} plăți.`
      : `Abonamentul ${order.reference} s-a oprit după ${payments} ${payments === 1 ? 'plată' : 'plăți'}.`,
    rows: [
      ...customerRows(order),
      ['Plăți încasate', String(payments)],
      ['Ultimul plic', lastEdition],
      ['Motiv (Stripe)', subscription.cancellation_details?.reason ?? null],
      ...(completed ? ([['Email către client', customerEmailed ? 'trimis' : 'netrimis']] as Array<[string, string]>) : []),
    ],
    adminPath: orderAdminPath(order.id),
  })
  return { order: order.reference, status, changed: true, customerEmailed }
}

// ---------------------------------------------------------------------------
// charge.refunded
// ---------------------------------------------------------------------------

async function paymentForCharge(payload: Payload, charge: Stripe.Charge): Promise<Payment | null> {
  const paymentIntent = idOf(charge.payment_intent)
  if (!paymentIntent) return null

  const byIntent = await payload.find({
    collection: 'payments',
    where: { or: [{ stripePaymentIntentId: { equals: paymentIntent } }, { stripeKey: { equals: paymentIntent } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (byIntent.docs[0]) return byIntent.docs[0] as Payment

  // Plata unei facturi de abonament: factura se află prin plățile facturilor. O eroare
  // Stripe se propagă (500 → Stripe reîncearcă): altfel o rambursare reală ar fi ignorată.
  if (!hasStripeKey()) return null
  const invoicePayments = await stripeApi().invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentIntent }, limit: 1 })
  const invoiceId = idOf(invoicePayments.data[0]?.invoice)
  return invoiceId ? await findPaymentByKey(payload, invoiceId) : null
}

export async function handleChargeRefunded(charge: Stripe.Charge): Promise<EventResult> {
  const payload = await getPayload({ config })
  const payment = await paymentForCharge(payload, charge)
  if (!payment) {
    // Contul Stripe e comun cu magazinul Handmade Threads (WooCommerce): rambursările lui ajung și aici.
    payload.logger.info(`[posta-lunii] charge.refunded ${charge.id}: plata nu e a Poștei Lunii, ignorată`)
    return { ignored: 'unknown payment' }
  }

  const refunded = charge.amount_refunded / 100
  // Doar crește: rambursările parțiale pot sosi în altă ordine.
  if ((payment.refundedAmount ?? 0) >= refunded) return { payment: payment.id, changed: false }

  await payload.update({
    collection: 'payments',
    id: payment.id,
    data: { refundedAmount: refunded, refundedAt: new Date().toISOString() },
    overrideAccess: true,
    depth: 0,
  })

  const orderId = typeof payment.order === 'object' && payment.order ? payment.order.id : (payment.order as number | null)
  const order = orderId ? ((await payload.findByID({ collection: 'orders', id: orderId, depth: 0, overrideAccess: true, disableErrors: true })) as Order | null) : null
  if (!order) return { payment: payment.id, refunded, ignored: 'payment without order' }
  const full = charge.refunded

  // Rambursare integrală: plicurile acestei plăți care n-au plecat încă nu se mai trimit.
  let canceledShipments = 0
  if (full) {
    const result = await payload.update({
      collection: 'shipments',
      where: { and: [{ payment: { equals: payment.id } }, { status: { equals: 'pending' } }] },
      data: { status: 'canceled' },
      overrideAccess: true,
      depth: 0,
    })
    canceledShipments = result.docs.length
    if (payment.kind === 'initial') {
      await payload.update({ collection: 'orders', id: order.id, data: { paymentStatus: 'refunded' }, overrideAccess: true, depth: 0 })
    }
  }

  // Plicurile cu AWB deja emis nu se anulează singure: AWB-ul se anulează la Sameday, din admin.
  const awbIssued = full
    ? await payload.find({ collection: 'shipments', where: { and: [{ payment: { equals: payment.id } }, { status: { equals: 'awb-issued' } }] }, limit: 20, depth: 0, overrideAccess: true })
    : null
  const withAwb = (awbIssued?.docs ?? []).map((s) => s.awb).filter(Boolean) as string[]

  await notifyAdmin(payload, {
    title: full ? 'Plată rambursată' : 'Plată rambursată parțial',
    intro: `S-au rambursat ${lei(refunded)} din plata nr. ${payment.sequence ?? 1} a comenzii ${order.reference}.`,
    rows: [
      ...customerRows(order),
      ['Plata', lei(payment.amount)],
      ['Rambursat', lei(refunded)],
      ['Plicuri anulate', full ? String(canceledShipments) : 'niciunul (rambursare parțială — verifică manual)'],
      ['Plicuri cu AWB', withAwb.length ? `${withAwb.join(', ')} — anulează AWB-urile din Fișa comenzii` : null],
      ['Factura', payment.invoice?.number && !payment.invoice.dryRun ? `${payment.invoice.series} ${payment.invoice.number} — de stornat în SmartBill` : null],
    ],
    adminPath: orderAdminPath(order.id),
  })
  return { payment: payment.id, refunded, full, canceledShipments }
}
