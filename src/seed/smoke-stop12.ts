/**
 * Test de fum pentru oprirea după a 12-a plată (D-23), doar pe ramura dev și cu
 * cheia Stripe de test, pe un abonament real din sandbox (comanda `REF`, plătită
 * pe site). Adaugă plățile 2–11 în baza de date, simulează `invoice.paid` nr. 12,
 * verifică oprirea în Stripe, apoi încheierea; la final pune totul la loc.
 *
 * Rulează: `REF=PL-… pnpm payload run src/seed/smoke-stop12.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import type Stripe from 'stripe'

import { stripeApi, stripeLivemode } from '@/lib/stripe-api'
import { handleInvoicePaid, handleSubscriptionDeleted, handleSubscriptionUpdated } from '@/lib/stripe-events'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (stripeLivemode() || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw new Error('Refuz: cheia Stripe nu e de test.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

const { docs: [order] } = await payload.find({ collection: 'orders', where: { reference: { equals: process.env.REF ?? '' } }, limit: 1, depth: 0, overrideAccess: true })
if (!order?.stripeSubscriptionId) throw new Error('Comanda REF nu există sau nu are abonament.')
const subscriptionId = order.stripeSubscriptionId
const stripe = stripeApi()
const tag = `in_smoke12_${Date.now()}`
const now = Math.floor(Date.now() / 1000)

try {
  for (let n = 2; n <= 11; n++) {
    await payload.create({
      collection: 'payments',
      overrideAccess: true,
      data: { order: order.id, kind: 'renewal', sequence: n, amount: 75, paidAt: new Date().toISOString(), stripeKey: `${tag}_${n}` },
    })
  }

  const invoice = {
    id: `${tag}_12`,
    billing_reason: 'subscription_cycle',
    parent: { subscription_details: { subscription: subscriptionId, metadata: {} } },
    amount_paid: 7500,
    currency: 'ron',
    status_transitions: { paid_at: now },
    created: now,
    livemode: false,
  } as unknown as Stripe.Invoice
  const paid = await handleInvoicePaid(invoice)
  check('plata nr. 12 → oprire la final de perioadă', paid.sequence === 12 && paid.stop === 'cancel_at_period_end', paid)

  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  check('în Stripe: cancel_at_period_end', subscription.cancel_at_period_end === true)

  const again = await handleInvoicePaid(invoice)
  check('aceeași plată din nou: nimic dublat, deja oprit', again.payment === 'exists' && again.stop === 'already stopping', again)

  const updated = await handleSubscriptionUpdated(subscription)
  check('„se oprește” după 12 plăți: fără notificare de anulare', updated.status === 'canceling' && updated.reason === 'completed all payments', updated)

  const deleted = await handleSubscriptionDeleted({ ...subscription, status: 'canceled' } as Stripe.Subscription)
  check('încheiat: stare „completed”, emailul către client încercat', deleted.status === 'completed' && deleted.customerEmailed === false, deleted)
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția.
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false })
  const removed = await payload.delete({ collection: 'payments', where: { stripeKey: { like: tag } }, overrideAccess: true })
  const shipments = await payload.delete({ collection: 'shipments', where: { and: [{ order: { equals: order.id } }, { sequence: { greater_than: 1 } }] }, overrideAccess: true })
  await payload.update({ collection: 'orders', id: order.id, data: { subscriptionStatus: 'active' }, overrideAccess: true })
  const sub = await stripe.subscriptions.retrieve(subscriptionId)
  console.log(`pus la loc: ${removed.docs.length} plăți, ${shipments.docs.length} plicuri șterse; Stripe cancel_at_period_end=${sub.cancel_at_period_end}`)
}
process.exit()
