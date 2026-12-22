/**
 * Test de fum pentru webhook (doar pe baza de dezvoltare): simulează evenimentele
 * Stripe ale unui abonament și ale unui integral, verifică ce s-a creat și șterge
 * tot la final. Nu apelează Stripe. Rulează: `pnpm payload run src/seed/smoke-webhook.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import type Stripe from 'stripe'

import { recordOrder, recordSiteOrder } from '@/lib/orders'
import { purchaseInfo, type CheckoutSession } from '@/lib/stripe'
import {
  handleChargeRefunded,
  handleInvoicePaid,
  handleInvoicePaymentFailed,
  handleSubscriptionDeleted,
  handleSubscriptionUpdated,
} from '@/lib/stripe-events'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)

const tag = `smoke${Date.now()}`
const now = Math.floor(Date.now() / 1000)
const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

const session = (over: Partial<CheckoutSession>): CheckoutSession => ({
  id: `cs_test_${tag}a`,
  object: 'checkout.session',
  created: now,
  mode: 'subscription',
  status: 'complete',
  payment_status: 'paid',
  amount_total: 5500,
  currency: 'ron',
  client_reference_id: 'pl1_anual-recurent_0',
  livemode: false,
  customer: `cus_${tag}`,
  subscription: `sub_${tag}`,
  invoice: `in_${tag}1`,
  customer_details: {
    email: `${tag}@example.com`,
    name: 'Test Fum',
    phone: '+40700000000',
    address: { line1: 'Str. Lunii 1', line2: 'Bl. A, Ap. 2', city: 'Timișoara', state: 'Timiș', postal_code: '300001', country: 'RO' },
  },
  ...over,
})

const created: { orders: number[]; customers: number[] } = { orders: [], customers: [] }

try {
  // 1. Abonament nou prin Payment Link.
  const s1 = session({})
  const r1 = await recordOrder(s1, purchaseInfo(s1, 'posta-lunii'))
  created.orders.push(Number(r1.id))
  const o1 = await payload.findByID({ collection: 'orders', id: r1.id, depth: 0 })
  if (o1.customer) created.customers.push(Number(o1.customer))
  check('abonament: comanda creată cu client', r1.created && Boolean(o1.customer))
  check('abonament: prima ediție și 12 plicuri în total', Boolean(o1.firstEdition) && o1.envelopesTotal === 12, [o1.firstEdition, o1.envelopesTotal])
  check('abonament: livrare structurată', o1.deliveryMethod === 'posta-romana' && o1.delivery?.city === 'Timișoara')
  check('abonament: o plată, un plic', r1.records?.payment.sequence === 1 && r1.records?.shipments.length === 1)

  // 2. Același eveniment, a doua oară.
  const r1b = await recordOrder(s1, purchaseInfo(s1, 'posta-lunii'))
  const pays1 = await payload.count({ collection: 'payments', where: { order: { equals: o1.id } } })
  check('reîncercare: nimic dublat', !r1b.created && pays1.totalDocs === 1)

  // 3. invoice.paid la crearea abonamentului: ignorat (prima plată e din checkout).
  const create = await handleInvoicePaid({
    id: `in_${tag}1`, billing_reason: 'subscription_create', amount_paid: 5500, currency: 'ron', created: now, livemode: false,
    parent: { subscription_details: { subscription: `sub_${tag}`, metadata: {} } },
  } as unknown as Stripe.Invoice)
  check('invoice.paid subscription_create ignorat', create.ignored !== undefined, create)

  // 4. Plata lunară nr. 2 (forma nouă a facturii) și nr. 3 (forma veche).
  const renewal = (n: number, legacy = false) =>
    handleInvoicePaid({
      id: `in_${tag}${n}`, billing_reason: 'subscription_cycle', amount_paid: 5500, currency: 'ron', created: now, livemode: false,
      status_transitions: { paid_at: now },
      ...(legacy ? { subscription: `sub_${tag}` } : { parent: { subscription_details: { subscription: `sub_${tag}`, metadata: {} } } }),
    } as unknown as Stripe.Invoice)
  const p2 = await renewal(2)
  const p2b = await renewal(2)
  const p3 = await renewal(3, true)
  check('plata lunară nr. 2', p2.payment === 'created' && p2.sequence === 2, p2)
  check('plata lunară nr. 2, a doua oară: există', p2b.payment === 'exists' && p2b.sequence === 2)
  check('plata lunară nr. 3 (API vechi)', p3.sequence === 3, p3)
  const ships1 = await payload.find({ collection: 'shipments', where: { order: { equals: o1.id } }, sort: 'sequence', depth: 0 })
  check('trei plicuri, ediții consecutive', ships1.docs.length === 3, ships1.docs.map((s) => s.edition))

  // 5. Plată eșuată → restantă; apoi anulare → „se oprește”; apoi oprit.
  const fail = await handleInvoicePaymentFailed({
    id: `in_${tag}4`, attempt_count: 1, amount_due: 5500, next_payment_attempt: now + 86400, livemode: false,
    parent: { subscription_details: { subscription: `sub_${tag}`, metadata: {} } },
  } as unknown as Stripe.Invoice)
  const afterFail = await payload.findByID({ collection: 'orders', id: o1.id, depth: 0 })
  check('plată eșuată → restantă', afterFail.subscriptionStatus === 'past_due', fail)

  const sub = (over: Record<string, unknown>) => ({ id: `sub_${tag}`, metadata: {}, status: 'active', cancel_at_period_end: false, items: { data: [{ current_period_end: now + 20 * 86400 }] }, ...over }) as unknown as Stripe.Subscription
  const upd = await handleSubscriptionUpdated(sub({ cancel_at_period_end: true }))
  check('anulare din portal → se oprește la final de perioadă', upd.status === 'canceling', upd)
  const del = await handleSubscriptionDeleted(sub({ status: 'canceled', cancellation_details: { reason: 'cancellation_requested' } }))
  check('abonament oprit după 3 plăți → anulat (nu încheiat)', del.status === 'canceled', del)

  // 6. Integral, plată unică: 12 plicuri; rambursare integrală → plicurile anulate.
  const s2 = session({
    id: `cs_test_${tag}b`, mode: 'payment', amount_total: 66000, client_reference_id: 'ps1_anual-integral_0',
    subscription: null, invoice: null, payment_intent: `pi_${tag}`,
    customer_details: { email: `${tag}@example.com`, name: 'Test Fum', address: { line1: 'Main St 1', city: 'Wien', postal_code: '1010', country: 'AT' } },
  })
  const r2 = await recordOrder(s2, purchaseInfo(s2, 'posta-secreta'))
  created.orders.push(Number(r2.id))
  const o2 = await payload.findByID({ collection: 'orders', id: r2.id, depth: 0 })
  check('integral: același client (după email)', Number(o2.customer) === created.customers[0])
  check('integral: internațional, 12 plicuri', o2.deliveryMethod === 'posta-international' && r2.records?.shipments.length === 12, r2.records?.shipments.map((s) => s.edition))

  const refund = await handleChargeRefunded({ id: `ch_${tag}`, payment_intent: `pi_${tag}`, amount_refunded: 66000, refunded: true } as unknown as Stripe.Charge)
  const o2b = await payload.findByID({ collection: 'orders', id: o2.id, depth: 0 })
  check('rambursare integrală: 12 plicuri anulate, comanda rambursată', refund.canceledShipments === 12 && o2b.paymentStatus === 'refunded', refund)

  // 7. Comandă de pe site (/comanda): ciornă → plată; Sameday easybox, integral, cu reducere.
  const legacyCustomer = await payload.findByID({ collection: 'customers', id: created.customers[0], depth: 0 })
  check('newsletter: clientul din Payment Links e abonat, temei „client dinainte de lansare”', legacyCustomer.newsletter?.status === 'subscribed' && legacyCustomer.newsletter.source === 'existing' && Boolean(legacyCustomer.newsletter.subscribedAt && legacyCustomer.newsletter.unsubscribeToken), legacyCustomer.newsletter)
  const draft = await payload.create({
    collection: 'orders',
    overrideAccess: true,
    data: {
      reference: `PL-${tag}-SITE`, status: 'new', source: 'site', paymentStatus: 'pending', productLine: 'posta-lunii', variant: 'anual-integral',
      amount: 790, currency: 'ron', planAmount: 660, shippingAmount: 180, discountAmount: 50, couponCode: 'TEST50',
      name: 'Test Site', email: `${tag}@example.com`, phone: '0722123456', deliveryMethod: 'sameday-easybox',
      delivery: { country: 'RO', county: 'TM', city: 'Timisoara', lockerId: 2, lockerName: 'easybox Test', lockerAddress: 'Str. Test 1' },
      shippingAddress: 'Test Site\neasybox Test', envelopesTotal: 12, firstEdition: '2027-01',
      items: [{ kind: 'plan', name: 'Poșta Lunii – integral', quantity: 1, unitAmount: 660 }, { kind: 'shipping', name: 'Transport', quantity: 12, unitAmount: 15 }, { kind: 'discount', name: 'Reducere TEST50', quantity: 1, unitAmount: -50 }],
      meta: { marketingConsent: false },
      newsletter: 'declined',
    },
  })
  created.orders.push(draft.id)
  const s3 = session({
    id: `cs_test_${tag}c`, mode: 'payment', amount_total: 79000, client_reference_id: 'pl1_anual-integral_0', subscription: null, invoice: null,
    payment_intent: `pi_${tag}c`, metadata: { orderId: String(draft.id), reference: draft.reference, varianta: 'anual-integral', linie: 'posta-lunii', transport: '180' },
  })
  const info3 = purchaseInfo(s3, 'posta-lunii')
  check('Meta: valoarea fără transport (D-22), plata întreagă afișată', info3.value === 610 && info3.paid === 790, { value: info3.value, paid: info3.paid })
  const foreign = await recordSiteOrder({ ...s3, id: `cs_test_${tag}x`, metadata: { ...s3.metadata, reference: 'HT-ALTCEVA' } }, info3)
  check('site: referință străină pe același orderId → ignorată', Boolean(foreign && 'foreign' in foreign) && (await payload.findByID({ collection: 'orders', id: draft.id, depth: 0 })).paymentStatus === 'pending')
  const [a, b] = await Promise.all([recordSiteOrder(s3, info3), recordSiteOrder(s3, info3)])
  const createdOf = (r: Awaited<ReturnType<typeof recordSiteOrder>>) => (r && !('foreign' in r) ? r.created : undefined)
  check('site: livrări simultane → o singură „primă” procesare', [createdOf(a), createdOf(b)].filter(Boolean).length === 1, [createdOf(a), createdOf(b)])
  const o3 = await payload.findByID({ collection: 'orders', id: draft.id, depth: 0 })
  const pays3 = await payload.count({ collection: 'payments', where: { order: { equals: draft.id } } })
  const ships3 = await payload.find({ collection: 'shipments', where: { order: { equals: draft.id } }, limit: 20, depth: 0 })
  check('site: ciorna a devenit plătită, cu sesiunea', o3.paymentStatus === 'paid' && o3.stripeSessionId === s3.id && o3.amount === 790)
  check('site: o plată, 12 plicuri Sameday easybox', pays3.totalDocs === 1 && ships3.totalDocs === 12 && ships3.docs.every((s) => s.carrier === 'sameday' && s.deliveryType === 'easybox' && Number(s.lockerId) === 2))
  const declined = (await payload.findByID({ collection: 'customers', id: created.customers[0], depth: 0 })).newsletter
  check('newsletter: „Nu vreau” bifat pe site → dezabonat, cu data (o singură dată, deși livrarea vine de două ori)', declined?.status === 'unsubscribed' && Boolean(declined.unsubscribedAt), declined)
  const again3 = await recordSiteOrder(s3, info3)
  check('site: a treia livrare nu dublează nimic', createdOf(again3) === false && (await payload.count({ collection: 'payments', where: { order: { equals: draft.id } } })).totalDocs === 1)
  const missing = await recordSiteOrder(session({ id: `cs_test_${tag}d`, metadata: { orderId: '999999999' } }), info3)
  check('site: ciornă inexistentă → drumul vechi', missing === null)
  const legacy = purchaseInfo(s1, 'posta-lunii')
  check('Payment Link: valoarea Meta = suma plătită', legacy.value === legacy.paid && legacy.value === 55)
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția: testul s-ar opri „curat”.
  check('fără excepții', false, error instanceof Error ? error.stack : String(error))
} finally {
  for (const id of created.orders) {
    await payload.delete({ collection: 'shipments', where: { order: { equals: id } } })
    await payload.delete({ collection: 'payments', where: { order: { equals: id } } })
    await payload.delete({ collection: 'orders', id })
  }
  for (const id of created.customers) await payload.delete({ collection: 'customers', id })
  const left = await payload.count({ collection: 'customers', where: { email: { equals: `${tag}@example.com` } } })
  console.log(`curățat: ${created.orders.length} comenzi, ${created.customers.length} clienți; rămași: ${left.totalDocs}`)
  process.exit()
}
