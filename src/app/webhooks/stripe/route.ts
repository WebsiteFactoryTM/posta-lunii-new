import { after } from 'next/server'
import { getPayload } from 'payload'
import config from '@payload-config'
import type Stripe from 'stripe'

import { refreshCustomerTypesSafely, type CustomerTypeScope } from '@/lib/customer-type'
import { issueInvoiceSafely } from '@/lib/invoicing'
import { sendPurchaseToMeta } from '@/lib/meta-capi'
import { recordOrder, recordSiteOrder } from '@/lib/orders'
import { isPaid, purchaseInfo, resolveProductLine, sessionOwnership, verifyStripeEvent, type CheckoutSession } from '@/lib/stripe'
import { planPriceIds } from '@/lib/stripe-checkout'
import {
  handleChargeRefunded,
  handleInvoicePaid,
  handleInvoicePaymentFailed,
  handleSubscriptionDeleted,
  handleSubscriptionUpdated,
  type EventResult,
} from '@/lib/stripe-events'

/**
 * Webhook Stripe.
 *
 * - **Prima plată** (`checkout.session.*`): comanda în admin, clientul, plata,
 *   plicurile, emailurile (client și administrator) și Purchase la Meta prin
 *   Conversions API. Doar aici se raportează Purchase.
 * - **După prima plată** (`lib/stripe-events.ts`): plățile lunare (plată + plicul
 *   lunii), plățile eșuate, anulările, încheierea abonamentului, rambursările —
 *   cu notificare către administrator. Nimic de aici nu ajunge la Meta.
 *
 * În Stripe: Developers → Webhooks → endpoint https://www.postalunii.ro/webhooks/stripe,
 * cu evenimentele de mai jos (`PURCHASE_EVENTS` și `LIFECYCLE_EVENTS`).
 */

const PURCHASE_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])

const LIFECYCLE_EVENTS: Record<string, (object: unknown) => Promise<EventResult>> = {
  'invoice.paid': (object) => handleInvoicePaid(object as Stripe.Invoice),
  'invoice.payment_failed': (object) => handleInvoicePaymentFailed(object as Stripe.Invoice),
  'customer.subscription.updated': (object) => handleSubscriptionUpdated(object as Stripe.Subscription),
  'customer.subscription.deleted': (object) => handleSubscriptionDeleted(object as Stripe.Subscription),
  'charge.refunded': (object) => handleChargeRefunded(object as Stripe.Charge),
}

const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status })

/** Durata maximă: răspunsul pleacă repede, factura (`after`) rulează după el, în aceeași limită. */
export const maxDuration = 60

/**
 * Factura plății, după ce Stripe a primit răspunsul: SmartBill + PDF + email pot
 * dura zeci de secunde și nu au voie să întârzie confirmarea (Stripe ar retrimite).
 * Emiterea e atomică pe plată, deci retrimiterile nu dublează nimic.
 */
function invoiceAfterResponse(paymentId: unknown) {
  if (typeof paymentId !== 'number') return
  after(async () => {
    const payload = await getPayload({ config })
    const outcome = await issueInvoiceSafely(payload, paymentId)
    console.info(`[posta-lunii] factura plății ${paymentId}: ${JSON.stringify(outcome)}`)
  })
}

/**
 * Tipul clienților comenzii (Abonat / Neabonat, `lib/customer-type.ts`), după răspuns:
 * o plată, un abonament anulat sau încheiat, o rambursare îl pot schimba.
 */
function customerTypesAfterResponse(scope: CustomerTypeScope) {
  after(async () => {
    const payload = await getPayload({ config })
    const changed = await refreshCustomerTypesSafely(payload, scope)
    if (changed) console.info(`[posta-lunii] tipul clientului actualizat (${changed}): ${JSON.stringify(scope)}`)
  })
}

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) {
    console.error('[posta-lunii] STRIPE_WEBHOOK_SECRET lipsește — webhook-ul Stripe nu poate fi verificat.')
    return json({ error: 'not configured' }, 500)
  }

  const body = await request.text()
  const event = verifyStripeEvent(body, request.headers.get('stripe-signature'), secret)
  if (!event) return json({ error: 'invalid signature' }, 400)

  const lifecycle = LIFECYCLE_EVENTS[event.type]
  if (lifecycle) {
    // Eroare → 500 → Stripe reîncearcă; fiecare pas este idempotent.
    try {
      const result = await lifecycle(event.data.object)
      console.info(`[posta-lunii] ${event.type} ${event.id}: ${JSON.stringify(result)}`)
      invoiceAfterResponse(result.paymentId)
      customerTypesAfterResponse({
        references: typeof result.order === 'string' ? [result.order] : [],
        paymentIds: typeof result.payment === 'number' ? [result.payment] : typeof result.paymentId === 'number' ? [result.paymentId] : [],
      })
      return json({ received: true, ...result })
    } catch (error) {
      console.error(`[posta-lunii] ${event.type} ${event.id} nu a putut fi procesat`, error)
      return json({ error: `${event.type} failed` }, 500)
    }
  }

  if (!PURCHASE_EVENTS.has(event.type)) return json({ received: true, ignored: event.type })

  const session = event.data.object as CheckoutSession
  // Plățile cu confirmare întârziată ajung „complete” dar „unpaid”; comanda se
  // înregistrează la `checkout.session.async_payment_succeeded`, când banii sunt încasați.
  if (!isPaid(session)) return json({ received: true, skipped: 'not paid yet' })

  // 1. Comanda + emailurile. Dacă baza de date sau Stripe nu răspund, 500 → Stripe reîncearcă;
  //    o comandă deja înregistrată nu se dublează și nu retrimite emailurile.
  let order: { created: boolean }
  let info: ReturnType<typeof purchaseInfo>
  try {
    // Contul Stripe e comun cu Handmade Threads: sesiunile lor nu devin comenzi Poșta Lunii.
    if ((await sessionOwnership(session, planPriceIds())) === 'foreign') {
      console.info(`[posta-lunii] ${event.type} ${session.id}: sesiunea nu e a Poștei Lunii, ignorată`)
      return json({ received: true, ignored: 'not a Poșta Lunii session' })
    }
    // Poșta Lunii sau Poșta Secretă: după metadata `linie` din Stripe, apoi după referința de pe site.
    info = purchaseInfo(session, await resolveProductLine(session))
    // Comenzile de pe site (`/comanda`) au deja o ciornă; Payment Links creează comanda acum.
    const site = await recordSiteOrder(session, info)
    if (site && 'foreign' in site) return json({ received: true, ignored: 'order reference mismatch' })
    const recorded = site ?? (await recordOrder(session, info))
    order = recorded
    invoiceAfterResponse(recorded.records?.payment?.id)
    customerTypesAfterResponse({ orderIds: [recorded.id] })
  } catch (error) {
    console.error(`[posta-lunii] comanda pentru ${session.id} nu a putut fi înregistrată`, error)
    return json({ error: 'order failed' }, 500)
  }

  // 2. Meta Conversions API — doar dacă clientul a acceptat cookie-urile de marketing
  //    pe site (informația vine din client_reference_id, pus la click pe „Comandă”).
  //    Fiecare rezultat apare și în răspuns (vizibil în Stripe → Webhooks), și în logurile Vercel.
  const orderStatus = order.created ? 'created' : 'exists'
  if (!info.ref?.marketing) {
    console.info(`[posta-lunii] Purchase ${info.eventId}: fără acord de marketing (ref: ${session.client_reference_id ?? 'lipsă'}), nu se trimite la Meta`)
    return json({ received: true, order: orderStatus, meta: 'skipped: no marketing consent' })
  }

  try {
    const result = await sendPurchaseToMeta(session, info)
    if (!result.sent) {
      console.error(`[posta-lunii] Purchase ${info.eventId} netrimis la Meta: ${result.reason}`)
      return json({ received: true, order: orderStatus, meta: `skipped: ${result.reason}` })
    }
    console.info(`[posta-lunii] Purchase ${info.eventId} trimis la Meta (${info.line}): ${JSON.stringify(result.response)}`)
    return json({ received: true, order: orderStatus, meta: result.response })
  } catch (error) {
    // Rețea / 5xx: 500 → Stripe reîncearcă; Meta deduplică după event_id, iar comanda nu se dublează.
    console.error(`[posta-lunii] Purchase ${info.eventId}: eroare Meta CAPI`, error)
    return json({ error: 'meta capi failed' }, 500)
  }
}
