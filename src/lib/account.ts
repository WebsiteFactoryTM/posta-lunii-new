import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import type Stripe from 'stripe'

import type { Customer, Order, Payment, Shipment } from '@/payload-types'

import { orderView, type OrderView, type StripeFacts } from './account-view'
import { firstEditionFor } from './editions'
import { smartbillEnabled } from './smartbill'
import { periodEnd } from './stripe-events'
import { plannedEnd } from './subscription-status'
import { hasStripeKey, stripeApi } from './stripe-api'

/**
 * Datele contului (F4-2), citite pe server pentru clientul conectat. Un client
 * vede o comandă dacă e legată de el (`orders.customer`) sau dacă are emailul
 * lui (comenzile vechi, de dinaintea colecției de clienți). Orice acces la o
 * comandă, o plată sau o factură trece prin `ownedOrder` / `ownedPayment`.
 */

type Row = Record<string, unknown>
const rowsOf = (result: unknown) => ((result as { rows?: Row[] }).rows ?? []) as Row[]
const relId = (value: number | { id: number } | null | undefined) => (value == null ? null : typeof value === 'object' ? value.id : value)

export const ownsOrder = (customer: Customer, order: Pick<Order, 'customer' | 'email'>) =>
  relId(order.customer) === customer.id || (order.email ?? '').trim().toLowerCase() === customer.email

/** Comenzile plătite (sau rambursate) ale clientului, cele mai noi întâi. Ciornele nu apar. */
async function customerOrderIds(payload: Payload, customer: Customer): Promise<number[]> {
  const rows = rowsOf(
    await payload.db.drizzle.execute(sql`
      SELECT "id" FROM "orders"
      WHERE ("customer_id" = ${customer.id} OR lower("email") = ${customer.email})
        AND "payment_status" IN ('paid', 'refunded')
      ORDER BY "created_at" DESC
      LIMIT 50
    `),
  )
  return rows.map((row) => Number(row.id))
}

/** Starea abonamentului din Stripe, cu un termen scurt: pagina se afișează și fără ea. */
export async function subscriptionFacts(payload: Payload, subscriptionId: string | null | undefined): Promise<StripeFacts> {
  if (!subscriptionId || !hasStripeKey()) return null
  try {
    const subscription = await stripeApi().subscriptions.retrieve(subscriptionId, {}, { timeout: 6000, maxNetworkRetries: 0 })
    return factsOf(subscription)
  } catch (error) {
    payload.logger.warn(`[posta-lunii] cont: abonamentul ${subscriptionId} nu a putut fi citit din Stripe: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

export const factsOf = (subscription: Stripe.Subscription): NonNullable<StripeFacts> => ({
  status: subscription.status,
  cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
  // O dată de oprire pusă manual după a 12-a plată nu e o anulare: abonamentul se vede activ.
  cancelAt: subscription.cancel_at && !plannedEnd(subscription) ? new Date(subscription.cancel_at * 1000) : null,
  periodEnd: periodEnd(subscription),
})

const RUNNING = new Set(['active', 'past_due', 'canceling'])

export const viewOptions = (now = new Date()) => ({ now, currentEdition: firstEditionFor(now), invoicingEnabled: smartbillEnabled() })

/** Tot ce arată pagina `/cont`: comenzile, fiecare cu plicurile, plățile și abonamentul. */
export async function loadAccount(payload: Payload, customer: Customer): Promise<OrderView[]> {
  const ids = await customerOrderIds(payload, customer)
  if (!ids.length) return []
  const where = { order: { in: ids } }
  const [orders, payments, shipments] = await Promise.all([
    payload.find({ collection: 'orders', where: { id: { in: ids } }, sort: '-createdAt', limit: ids.length, depth: 0, overrideAccess: true }),
    payload.find({ collection: 'payments', where, sort: 'paidAt', limit: 1000, depth: 0, overrideAccess: true }),
    payload.find({ collection: 'shipments', where, sort: 'sequence', limit: 2000, depth: 0, overrideAccess: true }),
  ])
  const facts = await Promise.all(
    (orders.docs as Order[]).map((order) =>
      order.variant === 'anual-recurent' && RUNNING.has(order.subscriptionStatus ?? 'active') ? subscriptionFacts(payload, order.stripeSubscriptionId) : Promise.resolve(null),
    ),
  )
  const options = viewOptions()
  return (orders.docs as Order[]).map((order, index) => orderView(order, payments.docs as Payment[], shipments.docs as Shipment[], facts[index], options))
}

/** Comanda cu această referință, doar dacă e a clientului și e plătită. */
export async function ownedOrder(payload: Payload, customer: Customer, reference: string): Promise<Order | null> {
  if (!/^[A-Z]{2}-\d{8}-[A-Z0-9]{4,10}$/.test(reference)) return null
  const found = await payload.find({ collection: 'orders', where: { reference: { equals: reference } }, limit: 1, depth: 0, overrideAccess: true })
  const order = found.docs[0] as Order | undefined
  if (!order || !ownsOrder(customer, order) || (order.paymentStatus !== 'paid' && order.paymentStatus !== 'refunded')) return null
  return order
}

/** Vederea unei singure comenzi (paginile de acțiune). */
export async function loadOrderView(payload: Payload, order: Order): Promise<{ view: OrderView; facts: StripeFacts }> {
  const where = { order: { equals: order.id } }
  const [payments, shipments, facts] = await Promise.all([
    payload.find({ collection: 'payments', where, sort: 'paidAt', limit: 200, depth: 0, overrideAccess: true }),
    payload.find({ collection: 'shipments', where, sort: 'sequence', limit: 200, depth: 0, overrideAccess: true }),
    order.variant === 'anual-recurent' ? subscriptionFacts(payload, order.stripeSubscriptionId) : Promise.resolve(null),
  ])
  return { view: orderView(order, payments.docs as Payment[], shipments.docs as Shipment[], facts, viewOptions()), facts }
}

/** Plata, doar dacă aparține unei comenzi a clientului. */
export async function ownedPayment(payload: Payload, customer: Customer, paymentId: number): Promise<{ payment: Payment; order: Order } | null> {
  if (!Number.isInteger(paymentId) || paymentId <= 0) return null
  const payment = (await payload.findByID({ collection: 'payments', id: paymentId, depth: 0, overrideAccess: true, disableErrors: true })) as Payment | null
  if (!payment) return null
  const order = (await payload.findByID({ collection: 'orders', id: relId(payment.order)!, depth: 0, overrideAccess: true, disableErrors: true })) as Order | null
  if (!order || !ownsOrder(customer, order)) return null
  return { payment, order }
}
