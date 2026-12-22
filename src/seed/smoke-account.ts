/**
 * Test de fum pentru contul clientului (F4), doar pe ramura dev și cu cheia Stripe
 * de test, pe o comandă plătită pe site cu abonament din sandbox (`REF`):
 * conectarea cu cod, proprietatea comenzii, ce vede clientul, schimbarea livrării,
 * anularea și reluarea, pagina pentru card, prelungirea cu 12 luni. La final pune
 * totul la loc (comanda, plățile, plicurile, abonamentul din Stripe).
 *
 * Rulează: `REF=PL-… pnpm payload run src/seed/smoke-account.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'

import { loadOrderView, ownedOrder } from '@/lib/account'
import { changeDelivery } from '@/lib/account-delivery'
import { customerForLogin, requestLoginCode, verifyLoginCode } from '@/lib/account-login'
import { searchLockers } from '@/lib/lockers'
import { cancelSubscription, cardUpdateUrl, extendSubscription, resumeSubscription } from '@/lib/account-subscription'
import { accountKey, hashLoginCode } from '@/lib/account-token'
import { stripeApi, stripeLivemode } from '@/lib/stripe-api'
import type { Customer, Order } from '@/payload-types'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (stripeLivemode() || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw new Error('Refuz: cheia Stripe nu e de test.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}
const db = payload.db.drizzle
const fresh = async (id: number) => (await payload.findByID({ collection: 'orders', id, depth: 0, overrideAccess: true })) as Order

const { docs: [original] } = await payload.find({ collection: 'orders', where: { reference: { equals: process.env.REF ?? '' } }, limit: 1, depth: 0, overrideAccess: true })
if (!original?.stripeSubscriptionId || !original.email) throw new Error('Comanda REF nu există sau nu are abonament.')
const order = original as Order
const subscriptionId = order.stripeSubscriptionId!
const email = order.email!.trim().toLowerCase()
const stripe = stripeApi()
const tag = `in_smokeacc_${Date.now()}`
const existed = (await payload.find({ collection: 'customers', where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true })).docs.length > 0
let customer: Customer | null = null

try {
  // --- Conectarea (F4-1) ---
  customer = await customerForLogin(payload, email)
  check('clientul comenzii există (sau a fost creat din comandă)', Boolean(customer?.id))
  const first = await requestLoginCode(payload, email)
  check('cererea de cod: trimis', first.status === 'sent', first)
  const second = await requestLoginCode(payload, email)
  check('a doua cerere imediat: așteaptă', second.status === 'cooldown', second)
  const unknown = await requestLoginCode(payload, 'nimeni-niciodata@example.com')
  check('email necunoscut: același răspuns (fără enumerare)', unknown.status === 'sent', unknown)

  const key = accountKey(process.env.PAYLOAD_SECRET)
  await db.execute(sql`
    UPDATE "customers" SET "login_code_hash" = ${hashLoginCode(key, customer!.id, '123456')}, "login_code_expires_at" = now() + interval '10 minutes', "login_code_attempts" = 0
    WHERE "id" = ${customer!.id}
  `)
  const wrong = await verifyLoginCode(payload, email, '000000')
  check('cod greșit: mai sunt 4 încercări', wrong.status === 'wrong' && wrong.attemptsLeft === 4, wrong)
  const right = await verifyLoginCode(payload, email, '123456')
  check('cod corect: conectat', right.status === 'ok', right)
  const reused = await verifyLoginCode(payload, email, '123456')
  check('același cod a doua oară: nu mai merge', reused.status !== 'ok', reused)

  // --- Proprietatea și vederea (F4-2) ---
  check('comanda e a clientului', (await ownedOrder(payload, customer!, order.reference))?.id === order.id)
  check('alt client nu o vede', (await ownedOrder(payload, { ...customer!, id: -1, email: 'altcineva@example.com' }, order.reference)) === null)
  const { view } = await loadOrderView(payload, order)
  check('vederea: plicuri, abonament, acțiuni', view.envelopes.length === (order.envelopesTotal || 12) && Boolean(view.subscription?.canCancel) && view.canChangeDelivery, {
    envelopes: view.envelopes.length,
    sub: view.subscription && { status: view.subscription.status, made: view.subscription.made, canCancel: view.subscription.canCancel, next: view.subscription.nextPayment },
  })

  // --- Livrarea (F4-3) ---
  // Aceeași metodă ca a comenzii (celelalte au alt preț): la easybox alt easybox, altfel altă adresă.
  const method = order.deliveryMethod ?? 'posta-romana'
  const easybox = method === 'sameday-easybox'
  const home = { country: 'RO', name: 'Test Cont', phone: '0712345678', county: 'TM', city: 'Timișoara', street: 'Strada Testului 1', details: 'Ap. 2', postalCode: '300001', lockerId: null }
  const locker = easybox ? (await searchLockers(payload, { kind: 'text', q: 'timisoara', limit: 5 })).find((l) => l.lockerId !== order.delivery?.lockerId) : null
  if (easybox && !locker) throw new Error('Niciun easybox în baza de date: rulează sync-lockers.')
  const delivery = await changeDelivery(payload, order, easybox ? { ...home, method, county: '', city: '', street: '', details: '', postalCode: '', lockerId: locker!.lockerId } : { ...home, method })
  const moved = await fresh(order.id)
  const pending = await payload.find({ collection: 'shipments', where: { and: [{ order: { equals: order.id } }, { status: { equals: 'pending' } }] }, limit: 20, depth: 0, overrideAccess: true })
  if (easybox) {
    check('easybox-ul nou pe comandă', delivery.ok && moved.delivery?.lockerId === locker!.lockerId && Boolean(moved.shippingAddress?.includes(locker!.name)), delivery)
    check('plicurile neexpediate au easybox-ul nou', pending.docs.every((s) => s.lockerId === locker!.lockerId), pending.docs.map((s) => s.lockerId))
    const toHome = await changeDelivery(payload, moved, { ...home, method: 'sameday-home' })
    check('easybox → la adresă (15 → 20 lei): refuzată', !toHome.ok, toHome)
  } else {
    check('adresa nouă pe comandă', delivery.ok && Boolean(moved.shippingAddress?.includes('Strada Testului 1')), delivery)
    check('plicurile neexpediate au adresa nouă', pending.docs.every((s) => s.address?.includes('Strada Testului 1')), pending.docs.map((s) => s.address))
  }
  const other = await changeDelivery(payload, order, { country: 'RO', method: 'posta-international', name: 'X', phone: '0712345678', county: '', city: '', street: '', details: '', postalCode: '', lockerId: null })
  check('altă metodă (alt preț): refuzată', !other.ok)

  // --- Anularea și reluarea (F4-4) ---
  const canceled = await cancelSubscription(payload, await fresh(order.id), 'altceva', 'test de fum')
  const afterCancel = await stripe.subscriptions.retrieve(subscriptionId)
  check('anulat: în Stripe la final de perioadă, în baza de date „canceling”', canceled.ok && afterCancel.cancel_at_period_end && (await fresh(order.id)).subscriptionStatus === 'canceling', canceled)
  const resumed = await resumeSubscription(payload, await fresh(order.id))
  const afterResume = await stripe.subscriptions.retrieve(subscriptionId)
  check('reluat: Stripe fără oprire, „active”', resumed.ok && !afterResume.cancel_at_period_end && (await fresh(order.id)).subscriptionStatus === 'active', resumed)

  const card = await cardUpdateUrl(payload, customer!, await fresh(order.id))
  check('pagina pentru card (portalul Stripe)', Boolean(card?.startsWith('https://billing.stripe.com/')), card?.slice(0, 40))

  // --- Prelungirea (F4-6): 11 plăți făcute, oprirea pusă după a 12-a ---
  for (let n = 2; n <= 11; n++) {
    await payload.create({ collection: 'payments', overrideAccess: true, data: { order: order.id, kind: 'renewal', sequence: n, amount: 75, paidAt: new Date().toISOString(), stripeKey: `${tag}_${n}` } })
  }
  const early = await loadOrderView(payload, await fresh(order.id))
  check('la a 11-a plată: se poate prelungi', Boolean(early.view.subscription?.canExtend), early.view.subscription)
  await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true })
  await db.execute(sql`UPDATE "orders" SET "subscription_status" = 'canceling' WHERE "id" = ${order.id}`)
  const extended = await extendSubscription(payload, await fresh(order.id))
  const afterExtend = await fresh(order.id)
  const stripeAfterExtend = await stripe.subscriptions.retrieve(subscriptionId)
  check('prelungit: 24 de plicuri, activ, oprirea scoasă din Stripe', extended.ok && afterExtend.envelopesTotal === 24 && afterExtend.subscriptionStatus === 'active' && !stripeAfterExtend.cancel_at_period_end, {
    extended,
    total: afterExtend.envelopesTotal,
    status: afterExtend.subscriptionStatus,
  })
  const twice = await extendSubscription(payload, afterExtend)
  check('a doua prelungire imediat: refuzată (nu e încă momentul)', !twice.ok, twice)
} catch (error) {
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false })
  const removed = await payload.delete({ collection: 'payments', where: { stripeKey: { like: tag } }, overrideAccess: true })
  const shipments = await payload.delete({ collection: 'shipments', where: { and: [{ order: { equals: order.id } }, { sequence: { greater_than: 1 } }] }, overrideAccess: true })
  await payload.update({
    collection: 'orders',
    id: order.id,
    overrideAccess: true,
    depth: 0,
    data: {
      subscriptionStatus: original.subscriptionStatus ?? 'active',
      envelopesTotal: original.envelopesTotal ?? null,
      renewalReminderSentAt: original.renewalReminderSentAt ?? null,
      name: original.name,
      phone: original.phone,
      deliveryMethod: original.deliveryMethod,
      shippingAddress: original.shippingAddress,
      delivery: original.delivery,
    },
  })
  if (customer && !existed) await payload.delete({ collection: 'customers', id: customer.id, overrideAccess: true })
  else if (customer) await db.execute(sql`UPDATE "customers" SET "login_code_hash" = NULL, "login_code_sent_at" = NULL, "login_send_count" = 0 WHERE "id" = ${customer.id}`)
  const restored = await fresh(order.id)
  console.log(
    `pus la loc: ${removed.docs.length} plăți, ${shipments.docs.length} plicuri șterse; comanda ${restored.subscriptionStatus}, ${restored.envelopesTotal ?? 'implicit'} plicuri, adresa ${restored.shippingAddress === original.shippingAddress ? 'veche' : 'DIFERITĂ'}`,
  )
}
process.exit()
