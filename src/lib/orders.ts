import { randomBytes } from 'crypto'
import { sql } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'

import {
  ADMIN_EMAIL,
  orderAdminEmail,
  orderCustomerEmail,
  postaSecretaAdminEmail,
  postaSecretaCustomerEmail,
  type OrderEmailData,
} from './email'
import type { Order } from '@/payload-types'

import type { ProductLine } from './checkout'
import { firstEditionFor } from './editions'
import { COMPANY } from './legal'
import { DELIVERY_METHODS, ENVELOPES, SHIPPING_FEE, type DeliveryMethod } from './pricing'
import { ensureShipments, initialSequences, recordPayment, upsertCustomer } from './records'
import { absoluteUrl } from './site'
import type { CheckoutSession, PurchaseInfo } from './stripe'

type Address = NonNullable<NonNullable<CheckoutSession['customer_details']>['address']>


/**
 * Cheia plății primei încasări: factura Stripe la abonamente (aceeași pe care o
 * aduce și `invoice.paid`), altfel plata, altfel sesiunea.
 */
export function checkoutPaymentKey(session: CheckoutSession) {
  const invoice = session.invoice ?? null
  const paymentIntent = session.payment_intent ?? null
  return { key: (session.mode === 'subscription' && invoice) || paymentIntent || invoice || session.id, invoice, paymentIntent }
}

/**
 * Clientul, plata și plicurile unei comenzi plătite. Idempotent: se rulează la
 * fiecare livrare a evenimentului `checkout.session.completed`, inclusiv când
 * comanda exista deja (o reîncercare după o eroare la jumătatea drumului).
 */
export async function ensureCheckoutRecords(order: Order, session: CheckoutSession) {
  const payload = await getPayload({ config })
  let current = order

  if (!current.customer && current.email) {
    const customer = await upsertCustomer(payload, {
      email: current.email,
      name: current.name,
      phone: current.phone,
      country: current.delivery?.country,
      stripeCustomerId: session.customer ?? null,
      // Alegerea de pe `/comanda` (F6); se aplică o singură dată, când comanda primește clientul.
      newsletter: current.newsletter ?? null,
    })
    current = await payload.update({ collection: 'orders', id: current.id, data: { customer: customer.id }, overrideAccess: true, depth: 0 })
  }

  const { key, invoice, paymentIntent } = checkoutPaymentKey(session)
  const { payment } = await recordPayment(payload, {
    order: current,
    stripeKey: key,
    stripeInvoiceId: invoice,
    stripePaymentIntentId: paymentIntent,
    amount: (session.amount_total ?? 0) / 100,
    currency: session.currency ?? 'ron',
    paidAt: new Date(session.created * 1000),
    kind: 'initial',
    livemode: session.livemode,
  })

  const shipments = await ensureShipments(payload, current, initialSequences(current), payment)
  // Factura (F3) se emite după răspunsul către Stripe (`after()` în webhook), ca să nu-l întârzie.
  return { order: current, payment, shipments }
}

/** „PL-20261213-A1B2C3” (Poșta Lunii) sau „PS-…” (Poșta Secretă). */
export const newOrderReference = (line: ProductLine | null | undefined, now = new Date()) =>
  `${line === 'posta-secreta' ? 'PS' : 'PL'}-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`

function formatAddress(name: string | null | undefined, address: Address | null | undefined) {
  if (!address) return null
  const cityLine = [address.postal_code, address.city].filter(Boolean).join(' ')
  const lines = [name, address.line1, address.line2, cityLine, address.state, address.country === 'RO' ? 'România' : address.country]
  return lines.filter(Boolean).join('\n') || null
}

/**
 * Înregistrează comanda (o singură dată per sesiune Stripe) și trimite emailurile
 * către client și administrator. Stripe poate trimite același eveniment de mai
 * multe ori; a doua oară comanda există deja și nu se mai trimite nimic.
 */
export async function recordOrder(session: CheckoutSession, info: PurchaseInfo) {
  const payload = await getPayload({ config })

  const existing = await payload.find({
    collection: 'orders',
    where: { stripeSessionId: { equals: session.id } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs.length) {
    const found = existing.docs[0] as Order
    // Emailurile pierdute la o încercare anterioară (comanda salvată, funcția oprită înainte de trimitere).
    if (await claimOrderEmails(payload, found.id)) await sendOrderEmails(payload, found.id, orderEmailData(found, info), info.line === 'posta-secreta')
    const records = await ensureCheckoutRecords(found, session)
    return { created: false as const, id: found.id, records }
  }

  const customer = session.customer_details ?? {}
  const shipping = session.collected_information?.shipping_details ?? session.shipping_details ?? null
  const address = shipping?.address ?? customer.address ?? null
  const country = address?.country || 'RO'
  const now = new Date()
  const secret = info.line === 'posta-secreta'
  const reference = newOrderReference(info.line, now)

  const order: OrderEmailData = {
    reference,
    variant: info.variant,
    variantName: info.contentName,
    amount: info.value,
    currency: info.currency,
    name: customer.name || shipping?.name,
    email: customer.email,
    phone: customer.phone,
    shippingAddress: formatAddress(shipping?.name ?? customer.name, shipping?.address ?? customer.address),
    createdAt: now,
    stripeSessionId: session.id,
    livemode: session.livemode,
  }

  const doc = await payload.create({
    collection: 'orders',
    overrideAccess: true,
    data: {
      reference,
      status: 'new',
      productLine: info.line,
      variant: order.variant,
      amount: order.amount,
      currency: order.currency,
      name: order.name,
      email: order.email,
      phone: order.phone,
      shippingAddress: order.shippingAddress,
      stripeSessionId: session.id,
      stripeCustomerId: session.customer ?? undefined,
      stripeSubscriptionId: session.subscription ?? undefined,
      livemode: session.livemode,
      // Comenzile prin Payment Links: livrare prin Poșta Română, adresa colectată de Stripe.
      source: 'payment-link',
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
      planAmount: order.amount,
      shippingAmount: 0,
      // Un abonament are 12 plicuri și când varianta nu se recunoaște după sumă (preț schimbat, cod promoțional):
      // cu 1, a doua plată ar fi oprit abonamentul.
      envelopesTotal: order.variant ? ENVELOPES[order.variant] : session.mode === 'subscription' ? ENVELOPES['anual-recurent'] : 1,
      firstEdition: firstEditionFor(new Date(session.created * 1000)),
      subscriptionStatus: session.mode === 'subscription' ? 'active' : undefined,
      meta: { marketingConsent: info.ref?.marketing ?? false, fbp: info.ref?.fbp, fbc: info.ref?.fbc },
    },
  })

  let emails = { customerEmailSent: false, adminEmailSent: false }
  if (await claimOrderEmails(payload, doc.id)) emails = await sendOrderEmails(payload, doc.id, order, secret)
  const { customerEmailSent, adminEmailSent } = emails

  // Clientul, plata și plicurile — după emailuri: dacă pasul acesta pică, webhook-ul
  // răspunde 500, Stripe reîncearcă, comanda există deja și se reia doar pasul acesta.
  const records = await ensureCheckoutRecords(doc as Order, session)

  return { created: true as const, id: doc.id, customerEmailSent, adminEmailSent, records }
}

/**
 * Emailurile comenzii pleacă o singură dată: cine „ia” comanda atomic le trimite.
 * Separat de trecerea în „plătită”, ca o eroare între cele două (bază de date,
 * funcție oprită) să nu lase comanda fără emailuri la reîncercarea Stripe.
 */
async function claimOrderEmails(payload: Payload, orderId: number) {
  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "emails_claimed_at" = now()
    WHERE "id" = ${orderId} AND "emails_claimed_at" IS NULL
    RETURNING "id"
  `)
  return (claimed.rows?.length ?? 0) === 1
}

/** Confirmarea către client și notificarea către administrator; marchează pe comandă ce a plecat. */
async function sendOrderEmails(payload: Payload, orderId: number, order: OrderEmailData, secret: boolean) {
  let customerEmailSent = false
  let adminEmailSent = false

  // Fără Resend, Payload doar scrie emailurile în consolă: nu le marcăm ca trimise.
  if (!process.env.RESEND_API_KEY) {
    payload.logger.warn(`[posta-lunii] comanda ${order.reference} salvată; RESEND_API_KEY lipsește, emailurile nu au plecat.`)
    return { customerEmailSent, adminEmailSent }
  }

  if (order.email) {
    try {
      await payload.sendEmail({ to: order.email, replyTo: COMPANY.email, ...(secret ? postaSecretaCustomerEmail(order) : orderCustomerEmail(order)) })
      customerEmailSent = true
    } catch (error) {
      payload.logger.error({ err: error }, `[posta-lunii] emailul de confirmare pentru ${order.reference} nu a plecat`)
    }
  }
  try {
    const adminUrl = absoluteUrl(`/admin/collections/orders/${orderId}`)
    await payload.sendEmail({ to: ADMIN_EMAIL, replyTo: order.email ?? undefined, ...(secret ? postaSecretaAdminEmail(order, adminUrl) : orderAdminEmail(order, adminUrl)) })
    adminEmailSent = true
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] notificarea de comandă ${order.reference} nu a plecat`)
  }

  if (customerEmailSent || adminEmailSent) {
    await payload.update({ collection: 'orders', id: orderId, overrideAccess: true, data: { customerEmailSent, adminEmailSent } })
  }
  return { customerEmailSent, adminEmailSent }
}

/**
 * Comanda pornită din `/comanda` (sesiunea are `metadata.orderId`): ciorna
 * `pending` devine plătită. Trecerea se face atomic în baza de date, deci la
 * livrări repetate sau simultane ale evenimentului emailurile pleacă o singură
 * dată; clientul, plata și plicurile se completează idempotent la fiecare
 * livrare. `null` = ciorna nu există (se continuă pe drumul vechi).
 */
export async function recordSiteOrder(session: CheckoutSession, info: PurchaseInfo) {
  const orderId = Number(session.metadata?.orderId)
  if (!Number.isInteger(orderId) || orderId <= 0) return null
  const payload = await getPayload({ config })

  const draft = (await payload.findByID({ collection: 'orders', id: orderId, depth: 0, overrideAccess: true, disableErrors: true })) as Order | null
  if (!draft) {
    payload.logger.error(`[posta-lunii] sesiunea ${session.id} trimite la comanda ${orderId}, care nu există; o înregistrez ca nouă.`)
    return null
  }
  // `orderId` e o cheie generică: în contul comun, doar referința confirmă că sesiunea e a acestei comenzi.
  if (session.metadata?.reference !== draft.reference) {
    payload.logger.error(`[posta-lunii] sesiunea ${session.id} are orderId ${orderId}, dar referința „${session.metadata?.reference ?? ''}” nu e a comenzii ${draft.reference}; ignorată.`)
    return { foreign: true as const }
  }

  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "payment_status" = 'paid', "updated_at" = now()
    WHERE "id" = ${orderId} AND "payment_status" = 'pending'
    RETURNING "id"
  `)
  const first = (claimed.rows?.length ?? 0) === 1

  const details = session.customer_details ?? {}
  const order = (await payload.update({
    collection: 'orders',
    id: orderId,
    overrideAccess: true,
    depth: 0,
    data: {
      stripeSessionId: session.id,
      stripeCustomerId: session.customer ?? draft.stripeCustomerId ?? undefined,
      stripeSubscriptionId: session.subscription ?? draft.stripeSubscriptionId ?? undefined,
      amount: (session.amount_total ?? 0) / 100,
      currency: session.currency ?? 'ron',
      livemode: session.livemode,
      name: draft.name || details.name || undefined,
      phone: draft.phone || details.phone || undefined,
      subscriptionStatus: session.mode === 'subscription' ? (draft.subscriptionStatus ?? 'active') : undefined,
      firstEdition: draft.firstEdition || firstEditionFor(new Date(session.created * 1000)),
    },
  })) as Order

  let emails = { customerEmailSent: false, adminEmailSent: false }
  if (await claimOrderEmails(payload, orderId)) emails = await sendOrderEmails(payload, orderId, orderEmailData(order, info), info.line === 'posta-secreta')

  const records = await ensureCheckoutRecords(order, session)
  return { created: first, id: orderId, ...emails, records }
}

/** Datele din email ale unei comenzi făcute pe site: livrarea, transportul și reducerea, separat. */
export function orderEmailData(order: Order, info: PurchaseInfo): OrderEmailData {
  const method = (order.deliveryMethod ?? 'posta-romana') as DeliveryMethod
  const recurring = order.variant === 'anual-recurent'
  return {
    reference: order.reference,
    variant: order.variant ?? info.variant,
    variantName: info.contentName,
    amount: order.amount ?? info.paid,
    currency: order.currency ?? info.currency,
    name: order.name,
    email: order.email,
    phone: order.phone,
    shippingAddress: order.shippingAddress,
    createdAt: new Date(order.createdAt),
    stripeSessionId: order.stripeSessionId ?? '',
    livemode: Boolean(order.livemode),
    delivery: DELIVERY_METHODS[method],
    shippingAmount: order.shippingAmount ?? 0,
    discount: order.discountAmount ? { code: order.couponCode ?? '', amount: order.discountAmount } : null,
    // Suma lunilor următoare: salvată pe comandă la checkout (ține cont de durata reducerii).
    monthlyAmount: recurring ? (order.monthlyAmount ?? (!order.discountAmount ? (order.planAmount ?? 0) + SHIPPING_FEE[method] : undefined)) : undefined,
  }
}
