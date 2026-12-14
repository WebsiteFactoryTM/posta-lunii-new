import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import type Stripe from 'stripe'

import type { Customer, Order } from '@/payload-types'

import { envelopesOf } from './account-view'
import { editionLabel, editionOf } from './editions'
import { subscriptionCanceledEmail, subscriptionExtendedEmail, subscriptionResumedEmail } from './email'
import { notifyAdmin, notifyCustomer, orderAdminPath } from './notify'
import { orderFirstEdition } from './records'
import { absoluteUrl } from './site'
import { paymentsMade, periodEnd } from './stripe-events'
import { plannedEnd } from './subscription-status'
import { hasStripeKey, stripeApi } from './stripe-api'

/**
 * Abonamentul, din contul clientului (F4-4, F4-6): anulare, reluare,
 * prelungire cu încă 12 luni, schimbarea cardului.
 *
 * Regula comună: starea comenzii se scrie în bază ÎNAINTE de Stripe, atomic,
 * din starea citită. Așa, un dublu-click nu face două schimbări, iar webhook-ul
 * `customer.subscription.updated` care urmează găsește starea deja la zi și nu
 * trimite a doua notificare (aceasta pleacă de aici, cu motivul). Dacă Stripe
 * refuză, starea se pune la loc.
 */

export type AccountResult = { ok: true; notice?: string } | { ok: false; error: string }

const UNAVAILABLE: AccountResult = { ok: false, error: 'Nu am putut face schimbarea acum. Încearcă din nou peste câteva minute sau scrie-ne și te ajutăm.' }

const formatDate = (date: Date | null) => (date ? new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeZone: 'Europe/Bucharest' }).format(date) : null)
const lei = (amount: number) => `${new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(amount)} lei`
const customerRows = (order: Order): Array<[string, string | null | undefined]> => [
  ['Comanda', order.reference],
  ['Client', order.name],
  ['Email', order.email],
  ['Telefon', order.phone],
]
const line = (order: Order) => (order.productLine === 'posta-secreta' ? 'posta-secreta' : 'posta-lunii') as 'posta-lunii' | 'posta-secreta'

type Live = { subscription: Stripe.Subscription; made: number; total: number }

/** Abonamentul din Stripe, acum, și câte plăți are. `null` = nu e un abonament de-al nostru care merge. */
async function live(payload: Payload, order: Order): Promise<Live | null> {
  if (order.variant !== 'anual-recurent' || !order.stripeSubscriptionId || !hasStripeKey()) return null
  const subscription = await stripeApi().subscriptions.retrieve(order.stripeSubscriptionId)
  const made = await paymentsMade(payload, order.id, subscription.id)
  return { subscription, made, total: envelopesOf(order) }
}

/** Trecerea comenzii dintr-o stare în alta, doar dacă e încă în cea citită. */
async function moveStatus(payload: Payload, orderId: number, from: string[], to: string): Promise<boolean> {
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "subscription_status" = ${to}, "updated_at" = now()
    WHERE "id" = ${orderId} AND coalesce("subscription_status", 'active') IN (${sql.join(
      from.map((value) => sql`${value}`),
      sql`, `,
    )})
    RETURNING "id"
  `)
  return ((result as { rows?: unknown[] }).rows?.length ?? 0) === 1
}

/** Revenirea după o eroare Stripe: doar dacă starea e încă cea pusă de noi (un webhook sosit între timp are întâietate). */
async function setStatus(payload: Payload, orderId: number, status: string, from: string) {
  await payload.db.drizzle.execute(sql`UPDATE "orders" SET "subscription_status" = ${status}, "updated_at" = now() WHERE "id" = ${orderId} AND "subscription_status" = ${from}`)
}

/**
 * Comanda spune „se oprește”, dar Stripe nu are nicio oprire: o anulare mai veche nu a ajuns la Stripe
 * (funcție oprită la mijloc). După un minut nu mai e un dublu-clic în lucru și starea se repară.
 */
const staleCanceling = (order: Order, subscription: Stripe.Subscription) =>
  order.subscriptionStatus === 'canceling' && !subscription.cancel_at_period_end && !subscription.cancel_at && Date.parse(order.updatedAt) < Date.now() - 60_000

// ---------------------------------------------------------------------------
// Anularea (F4-4)
// ---------------------------------------------------------------------------

export const CANCEL_REASONS = {
  'prea-scump': { label: 'Costă prea mult pentru mine acum', feedback: 'too_expensive' },
  'nu-am-timp': { label: 'Nu am timp să mă bucur de plicuri', feedback: 'unused' },
  cadou: { label: 'A fost un cadou sau pentru o perioadă anume', feedback: 'other' },
  altceva: { label: 'Alt motiv', feedback: 'other' },
} as const satisfies Record<string, { label: string; feedback: Stripe.SubscriptionUpdateParams.CancellationDetails.Feedback }>

export type CancelReason = keyof typeof CANCEL_REASONS
export const isCancelReason = (value: unknown): value is CancelReason => typeof value === 'string' && value in CANCEL_REASONS

export async function cancelSubscription(payload: Payload, order: Order, reason: CancelReason | null, comment: string): Promise<AccountResult> {
  const state = await live(payload, order).catch((error) => {
    payload.logger.error({ err: error }, `[posta-lunii] cont: abonamentul ${order.reference} nu a putut fi citit pentru anulare`)
    return undefined
  })
  if (state === undefined) return UNAVAILABLE
  if (!state) return { ok: false, error: 'Comanda aceasta nu are un abonament care să poată fi anulat.' }
  const { subscription, made, total } = state
  const previous = order.subscriptionStatus ?? 'active'
  // O dată de oprire pusă manual după a 12-a plată (`plannedEnd`) nu e o anulare: anularea o înlocuiește cu sfârșitul lunii plătite.
  const redo = staleCanceling(order, subscription)
  if (subscription.cancel_at_period_end || (subscription.cancel_at && !plannedEnd(subscription)) || (previous === 'canceling' && !redo)) return { ok: true, notice: 'Abonamentul era deja anulat: se oprește la sfârșitul perioadei plătite.' }
  if (subscription.status === 'canceled' || !['active', 'past_due', 'canceling'].includes(previous)) return { ok: false, error: 'Abonamentul nu mai este activ.' }
  if (made >= total) return { ok: true, notice: 'Abonamentul se încheie oricum după această lună: nu mai urmează nicio plată.' }

  if (!redo && !(await moveStatus(payload, order.id, ['active', 'past_due'], 'canceling'))) return { ok: true, notice: 'Abonamentul era deja anulat.' }
  let updated: Stripe.Subscription
  try {
    updated = await stripeApi().subscriptions.update(subscription.id, {
      cancel_at_period_end: true,
      cancellation_details: {
        ...(reason ? { feedback: CANCEL_REASONS[reason].feedback } : {}),
        comment: ['Anulat de client, din contul de pe site.', reason ? CANCEL_REASONS[reason].label : null, comment || null].filter(Boolean).join(' — ').slice(0, 4000),
      },
    })
  } catch (error) {
    // Stripe nu a primit anularea: comanda arată din nou ce e adevărat (activ), ca anularea să poată fi reîncercată.
    await setStatus(payload, order.id, redo ? 'active' : previous, 'canceling')
    payload.logger.error({ err: error }, `[posta-lunii] cont: anularea abonamentului ${order.reference} a eșuat în Stripe`)
    return UNAVAILABLE
  }

  const endsOn = formatDate(updated.cancel_at ? new Date(updated.cancel_at * 1000) : periodEnd(updated))
  const lastEdition = made ? editionLabel(editionOf(orderFirstEdition(order), made)) : null
  await notifyCustomer(payload, order.email, subscriptionCanceledEmail({ name: order.name, reference: order.reference, line: line(order), endsOn, lastEdition }), 'abonament anulat din cont')
  await notifyAdmin(payload, {
    title: 'Abonament anulat din cont',
    intro: `Clientul a anulat abonamentul ${order.reference} din contul de pe site. Se oprește la sfârșitul perioadei plătite.`,
    rows: [...customerRows(order), ['Plăți făcute', `${made} din ${total}`], ['Se oprește la', endsOn], ['Ultimul plic', lastEdition], ['Motivul', reason ? CANCEL_REASONS[reason].label : 'nespus'], ['Mesajul clientului', comment || null]],
    adminPath: orderAdminPath(order.id),
  })
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Reluarea (anularea retrasă)
// ---------------------------------------------------------------------------

export async function resumeSubscription(payload: Payload, order: Order): Promise<AccountResult> {
  const state = await live(payload, order).catch(() => undefined)
  if (state === undefined) return UNAVAILABLE
  if (!state) return { ok: false, error: 'Comanda aceasta nu are un abonament de reluat.' }
  const { subscription, made, total } = state
  if (!subscription.cancel_at_period_end || subscription.status === 'canceled') {
    if (subscription.status !== 'canceled' && staleCanceling(order, subscription)) await setStatus(payload, order.id, 'active', 'canceling')
    return { ok: true, notice: 'Abonamentul este deja activ.' }
  }
  if (made >= total - 1) return { ok: false, error: 'Abonamentul e aproape de final: folosește „Continuă încă 12 luni”.' }

  if (!(await moveStatus(payload, order.id, ['canceling'], 'active'))) return { ok: true, notice: 'Abonamentul este deja activ.' }
  let updated: Stripe.Subscription
  try {
    updated = await stripeApi().subscriptions.update(subscription.id, { cancel_at_period_end: false })
  } catch (error) {
    await setStatus(payload, order.id, 'canceling', 'active')
    payload.logger.error({ err: error }, `[posta-lunii] cont: reluarea abonamentului ${order.reference} a eșuat în Stripe`)
    return UNAVAILABLE
  }
  const nextPayment = formatDate(periodEnd(updated))
  await notifyCustomer(payload, order.email, subscriptionResumedEmail({ name: order.name, reference: order.reference, line: line(order), nextPayment }), 'abonament reluat din cont')
  await notifyAdmin(payload, {
    title: 'Abonament reluat din cont',
    intro: `Clientul a retras anularea abonamentului ${order.reference}; abonamentul continuă.`,
    rows: [...customerRows(order), ['Plăți făcute', `${made} din ${total}`], ['Următoarea plată', nextPayment]],
    adminPath: orderAdminPath(order.id),
  })
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Prelungirea cu încă 12 luni (F4-6, D-23)
// ---------------------------------------------------------------------------

export const EXTENSION_MONTHS = 12

/**
 * Același abonament, același card, încă 12 plicuri: comanda primește 12 plicuri
 * în plus (oprirea automată se mută după ultimul), iar dacă oprirea era deja
 * pusă în Stripe (după a 12-a plată sau o dată fixă la abonamentele vechi), se
 * scoate. Plicurile noi continuă edițiile fără pauză.
 */
export async function extendSubscription(payload: Payload, order: Order): Promise<AccountResult> {
  const state = await live(payload, order).catch(() => undefined)
  if (state === undefined) return UNAVAILABLE
  if (!state) return { ok: false, error: 'Comanda aceasta nu are un abonament de prelungit.' }
  const { subscription, made, total } = state
  const previous = order.subscriptionStatus ?? 'active'
  if (subscription.status !== 'canceled' && (subscription.status === 'past_due' || subscription.status === 'unpaid' || previous === 'past_due')) return { ok: false, error: 'Ultima plată nu a trecut: actualizează întâi cardul, apoi poți prelungi.' }
  if (subscription.status === 'canceled' || !['active', 'canceling'].includes(previous)) return { ok: false, error: 'Abonamentul s-a încheiat. Poți începe unul nou din pagina de comandă.' }
  if (made < total - 1) return { ok: false, error: 'Prelungirea se poate face din ultimele două luni ale abonamentului.' }

  const next = total + EXTENSION_MONTHS
  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "envelopes_total" = ${next}, "subscription_status" = 'active', "renewal_reminder_sent_at" = NULL, "updated_at" = now()
    WHERE "id" = ${order.id} AND coalesce("envelopes_total", 12) = ${total} AND coalesce("subscription_status", 'active') IN ('active', 'canceling')
    RETURNING "id"
  `)
  if (((claimed as { rows?: unknown[] }).rows?.length ?? 0) !== 1) return { ok: true, notice: 'Abonamentul este deja prelungit.' }

  try {
    if (subscription.cancel_at_period_end) await stripeApi().subscriptions.update(subscription.id, { cancel_at_period_end: false })
    else if (subscription.cancel_at) await stripeApi().subscriptions.update(subscription.id, { cancel_at: '' })
  } catch (error) {
    await payload.db.drizzle.execute(sql`
      UPDATE "orders" SET "envelopes_total" = ${total}, "subscription_status" = ${previous}, "renewal_reminder_sent_at" = ${order.renewalReminderSentAt ?? null}, "updated_at" = now()
      WHERE "id" = ${order.id} AND "envelopes_total" = ${next} AND "subscription_status" = 'active'
    `)
    payload.logger.error({ err: error }, `[posta-lunii] cont: prelungirea abonamentului ${order.reference} a eșuat în Stripe`)
    return UNAVAILABLE
  }

  const first = orderFirstEdition(order)
  const fromEdition = editionLabel(editionOf(first, total + 1))
  const toEdition = editionLabel(editionOf(first, next))
  const monthly = order.monthlyAmount ?? order.amount ?? null
  await notifyCustomer(payload, order.email, subscriptionExtendedEmail({ name: order.name, reference: order.reference, line: line(order), months: EXTENSION_MONTHS, monthly, fromEdition, toEdition }), 'abonament prelungit')
  await notifyAdmin(payload, {
    title: 'Abonament prelungit cu 12 luni',
    intro: `Clientul a prelungit din cont abonamentul ${order.reference}: încă ${EXTENSION_MONTHS} plicuri, pe același card.`,
    rows: [...customerRows(order), ['Plăți făcute', `${made} din ${total}`], ['Plicuri noi', `${fromEdition} – ${toEdition}`], ['Plata lunară', monthly ? lei(monthly) : null]],
    adminPath: orderAdminPath(order.id),
  })
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Cardul: portalul Stripe, direct pe pasul „schimbă cardul”
// ---------------------------------------------------------------------------

/** Adresa la care clientul își schimbă cardul; `null` dacă nu se poate (atunci îi spunem să ne scrie). */
export async function cardUpdateUrl(payload: Payload, customer: Customer, order: Order): Promise<string | null> {
  try {
    const state = await live(payload, order)
    if (!state) return null
    const stripeCustomer = typeof state.subscription.customer === 'string' ? state.subscription.customer : state.subscription.customer.id
    const session = await stripeApi().billingPortal.sessions.create({
      customer: stripeCustomer,
      locale: 'ro',
      return_url: absoluteUrl('/cont'),
      ...(process.env.STRIPE_PORTAL_CONFIGURATION ? { configuration: process.env.STRIPE_PORTAL_CONFIGURATION } : {}),
      flow_data: {
        type: 'payment_method_update',
        after_completion: { type: 'redirect', redirect: { return_url: absoluteUrl('/cont?ok=card') } },
      },
    })
    return session.url
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] cont: portalul Stripe nu a putut fi deschis pentru ${order.reference}`)
    const fallback = process.env.STRIPE_CUSTOMER_PORTAL_URL
    return fallback ? `${fallback}?${new URLSearchParams({ prefilled_email: customer.email })}` : null
  }
}
