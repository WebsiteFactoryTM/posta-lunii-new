/**
 * Ce vede clientul în cont (F4-2), calculat din comandă, plăți, plicuri și
 * (opțional) starea abonamentului din Stripe. Modul pur, testat în
 * `account-view.test.ts`: aici stau și regulile „ce poate face clientul” —
 * anulare, reluare, prelungire, schimbarea adresei, a cardului. Acțiunile de pe
 * server le verifică din nou, cu aceleași funcții.
 */
import type { Order, Payment, Shipment } from '@/payload-types'

import { countryName, HOME_COUNTRY } from './countries'
import { editionLabel, editionOf } from './editions'
import { findCounty } from './ro-counties'

export type Line = 'posta-lunii' | 'posta-secreta'
export type Tone = 'ok' | 'warn' | 'alert' | 'muted'

/** Starea abonamentului citită din Stripe; `null` dacă Stripe nu a răspuns. */
export type StripeFacts = {
  status: string
  cancelAtPeriodEnd: boolean
  cancelAt: Date | null
  periodEnd: Date | null
} | null

export type EnvelopeState = 'delivered' | 'sent' | 'ready' | 'preparing' | 'scheduled' | 'future' | 'canceled'

export type EnvelopeView = {
  sequence: number
  edition: string
  label: string
  state: EnvelopeState
  stateLabel: string
  awb: string | null
  trackingUrl: string | null
}

export type InvoiceView =
  | { kind: 'download'; href: string; label: string }
  | { kind: 'pending' | 'none' | 'simulated' | 'request'; label: string }

export type PaymentView = {
  id: number
  paidAt: string
  amount: number
  label: string
  refunded: boolean
  invoice: InvoiceView
}

export type SubscriptionView = {
  status: NonNullable<Order['subscriptionStatus']>
  made: number
  total: number
  /** Următoarea plată lunară, dacă urmează una. */
  nextPayment: { date: Date; amount: number } | null
  /** Ziua de după care nu se mai retrage nimic (abonament anulat). */
  endsOn: Date | null
  canCancel: boolean
  canResume: boolean
  canExtend: boolean
  canUpdateCard: boolean
}

export type OrderView = {
  id: number
  reference: string
  line: Line
  productName: string
  planLabel: string
  createdAt: string
  pill: { label: string; tone: Tone }
  delivery: { method: string; recipient: string | null; lines: string[] }
  envelopes: EnvelopeView[]
  envelopesTotal: number
  delivered: number
  /** Primul plic care nu a plecat încă (sau e la curier). */
  next: EnvelopeView | null
  payments: PaymentView[]
  subscription: SubscriptionView | null
  canChangeDelivery: boolean
  /** O comandă nouă potrivită: „Comandă din nou”, „Încă 12 luni”, „Abonament nou”. */
  reorder: { href: string; label: string } | null
}

const PRODUCT: Record<Line, string> = { 'posta-lunii': 'Poșta Lunii', 'posta-secreta': 'Poșta Secretă' }
const PLAN: Record<string, string> = {
  lunar: 'Un plic',
  'anual-recurent': 'Abonament 12 luni, plată lunară',
  'anual-integral': 'Abonament 12 luni, plătit integral',
}
const METHOD: Record<string, string> = {
  'posta-romana': 'Poșta Română',
  'sameday-home': 'Sameday, la adresă',
  'sameday-easybox': 'Sameday, la easybox',
  'posta-international': 'Poșta Română, internațional',
}

/** „12 plicuri”, „24 de plicuri”: în română, de la 20 în sus (și la sute exacte) apare „de”. */
export const count = (n: number, word: string) => `${n} ${n > 0 && (n % 100 === 0 || n % 100 >= 20) ? 'de ' : ''}${word}`

export const trackingUrl = (awb: string) => `https://sameday.ro/status-colet/?awb=${encodeURIComponent(awb)}`

const relId = (value: number | { id: number } | null | undefined) => (value == null ? null : typeof value === 'object' ? value.id : value)

/** Câte plicuri are comanda (abonamentele prelungite au 24, 36…). */
export const envelopesOf = (order: Pick<Order, 'variant' | 'envelopesTotal'>) => order.envelopesTotal || (order.variant === 'lunar' ? 1 : 12)

/** Câte plăți are abonamentul: cele salvate (numărul cel mai mare). */
export const paymentsMadeLocally = (payments: Pick<Payment, 'sequence' | 'kind'>[]) =>
  payments.reduce((max, payment) => Math.max(max, Number(payment.sequence ?? (payment.kind === 'initial' ? 1 : 0))), 0)

function envelopeState(shipment: Shipment, currentEdition: string): { state: EnvelopeState; label: string } {
  switch (shipment.status) {
    case 'delivered':
      return { state: 'delivered', label: 'Livrat' }
    case 'sent':
      return { state: 'sent', label: 'Trimis' }
    case 'awb-issued':
      return { state: 'ready', label: 'Predat curierului' }
    case 'canceled':
      return { state: 'canceled', label: 'Anulat' }
    default:
      // Plicurile Poștei Române pleacă toate odată, la termenul ediției; o ediție trecută
      // nemarcată „Expediat” în admin a plecat deja. La Sameday contează doar AWB-ul.
      if (shipment.edition < currentEdition && shipment.carrier !== 'sameday') return { state: 'sent', label: 'Trimis' }
      return shipment.edition <= currentEdition ? { state: 'preparing', label: 'În pregătire' } : { state: 'scheduled', label: 'Programat' }
  }
}

const FINAL: EnvelopeState[] = ['delivered', 'sent', 'canceled']

function invoiceView(payment: Payment, options: { invoicingEnabled: boolean; now: Date }): InvoiceView {
  const { series, number, dryRun } = payment.invoice ?? {}
  if (payment.invoiceStatus === 'issued' && series && number) {
    return dryRun ? { kind: 'simulated', label: `Factura ${series} ${number} (simulare)` } : { kind: 'download', href: `/cont/factura/${payment.id}`, label: `Factura ${series} ${number}` }
  }
  if (!payment.amount) return { kind: 'none', label: 'Fără factură (0 lei)' }
  if (payment.refundedAt && Number(payment.refundedAmount ?? 0) >= payment.amount) return { kind: 'none', label: 'Rambursată' }
  const recent = options.now.getTime() - new Date(payment.paidAt).getTime() < 3 * 86_400_000
  if (options.invoicingEnabled && recent && payment.invoiceStatus !== 'skipped') return { kind: 'pending', label: 'Factura vine pe email' }
  // Plățile de dinainte de facturarea din site (factura a venit de la SmartBill) sau blocate: la cerere.
  return { kind: 'request', label: 'Cere factura' }
}

function deliveryView(order: Order) {
  const method = order.deliveryMethod ?? 'posta-romana'
  const d = order.delivery ?? {}
  let lines: string[]
  if (method === 'sameday-easybox' && d.lockerName) {
    lines = [d.lockerName, d.lockerAddress].filter(Boolean) as string[]
  } else if (d.street || d.city) {
    const county = d.country === HOME_COUNTRY || !d.country ? (findCounty(d.county)?.name ?? d.county) : d.county
    lines = [d.street, d.details, [d.postalCode, d.city].filter(Boolean).join(' '), county, d.country && d.country !== HOME_COUNTRY ? countryName(d.country) : null].filter(
      (line): line is string => Boolean(line),
    )
  } else {
    // Comenzile vechi (Payment Links): adresa e doar text; primul rând e numele.
    const text = (order.shippingAddress ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
    lines = text[0] && order.name && text[0] === order.name ? text.slice(1) : text
  }
  return { method: METHOD[method] ?? METHOD['posta-romana'], recipient: order.name ?? null, lines }
}

export type ViewOptions = {
  now: Date
  /** Ediția care se pregătește acum (`firstEditionFor(now)`). */
  currentEdition: string
  /** Emite site-ul facturi (SmartBill pornit)? */
  invoicingEnabled: boolean
}

export function orderView(order: Order, payments: Payment[], shipments: Shipment[], facts: StripeFacts, options: ViewOptions): OrderView {
  const line: Line = order.productLine === 'posta-secreta' ? 'posta-secreta' : 'posta-lunii'
  const variant = order.variant ?? 'lunar'
  const total = envelopesOf(order)
  const isSubscription = variant === 'anual-recurent'
  const ownShipments = shipments.filter((s) => relId(s.order) === order.id).sort((a, b) => a.sequence - b.sequence)
  const ownPayments = payments.filter((p) => relId(p.order) === order.id).sort((a, b) => new Date(a.paidAt).getTime() - new Date(b.paidAt).getTime())
  const made = isSubscription ? Math.max(paymentsMadeLocally(ownPayments), ownShipments.length ? ownShipments[ownShipments.length - 1].sequence : 0) : 0
  const status = isSubscription ? (order.subscriptionStatus ?? (facts?.status === 'canceled' ? 'canceled' : 'active')) : null
  const running = status === 'active' || status === 'past_due'
  const first = order.firstEdition || (ownShipments[0] ? editionOf(ownShipments[0].edition, 2 - ownShipments[0].sequence) : options.currentEdition)

  // Plicurile: cele create, apoi (la un abonament care merge) cele care urmează.
  const envelopes: EnvelopeView[] = ownShipments.map((shipment) => {
    const { state, label } = envelopeState(shipment, options.currentEdition)
    const awb = shipment.awb && !shipment.dryRun ? shipment.awb : null
    return {
      sequence: shipment.sequence,
      edition: shipment.edition,
      label: editionLabel(shipment.edition),
      state,
      stateLabel: label,
      awb,
      trackingUrl: awb && shipment.carrier === 'sameday' ? trackingUrl(awb) : null,
    }
  })
  if (isSubscription && running) {
    for (let sequence = (envelopes.at(-1)?.sequence ?? 0) + 1; sequence <= total; sequence++) {
      const edition = editionOf(first, sequence)
      envelopes.push({ sequence, edition, label: editionLabel(edition), state: 'future', stateLabel: 'Urmează', awb: null, trackingUrl: null })
    }
  }
  const delivered = envelopes.filter((e) => e.state === 'delivered' || e.state === 'sent').length
  const next = envelopes.find((e) => !FINAL.includes(e.state)) ?? null

  let subscription: SubscriptionView | null = null
  if (isSubscription && status) {
    const stopping = Boolean(facts?.cancelAtPeriodEnd || facts?.cancelAt)
    const endsOn = status === 'canceling' ? (facts?.cancelAt ?? facts?.periodEnd ?? null) : null
    const amount = order.monthlyAmount ?? order.amount ?? 0
    subscription = {
      status,
      made,
      total,
      nextPayment: running && !stopping && made < total && facts?.periodEnd ? { date: facts.periodEnd, amount } : null,
      endsOn,
      canCancel: running && made < total && !stopping,
      canResume: status === 'canceling' && Boolean(facts?.cancelAtPeriodEnd) && made < total - 1 && Boolean(endsOn && endsOn > options.now),
      canExtend: (status === 'active' || status === 'canceling') && made >= total - 1 && order.status !== 'cancelled',
      canUpdateCard: running,
    }
  }

  const unsent = envelopes.some((e) => (e.state === 'preparing' || e.state === 'scheduled') && !e.awb)
  const canChangeDelivery = order.paymentStatus === 'paid' && order.status !== 'cancelled' && (unsent || Boolean(subscription && running && made < total))

  return {
    id: order.id,
    reference: order.reference,
    line,
    productName: PRODUCT[line],
    // După o prelungire: „Abonament 24 de luni, plată lunară”.
    planLabel: isSubscription && total !== 12 ? `Abonament ${count(total, 'luni')}, plată lunară` : (PLAN[variant] ?? PLAN.lunar),
    createdAt: order.createdAt,
    pill: pillFor(order, subscription, envelopes),
    delivery: deliveryView(order),
    envelopes,
    envelopesTotal: total,
    delivered,
    next,
    payments: ownPayments.map((payment) => ({
      id: payment.id,
      paidAt: payment.paidAt,
      amount: payment.amount,
      label: paymentLabel(variant, payment, total),
      refunded: Boolean(payment.refundedAt),
      invoice: invoiceView(payment, options),
    })),
    subscription,
    canChangeDelivery,
    reorder: reorderFor(order, line, variant, subscription, envelopes),
  }
}

function paymentLabel(variant: string, payment: Payment, total: number) {
  if (variant === 'anual-recurent') return `Plata ${payment.sequence ?? 1} din ${total}`
  return variant === 'anual-integral' ? 'Plata integrală' : 'Plata comenzii'
}

function pillFor(order: Order, subscription: SubscriptionView | null, envelopes: EnvelopeView[]): OrderView['pill'] {
  if (order.paymentStatus === 'refunded') return { label: 'Rambursată', tone: 'muted' }
  if (subscription) {
    switch (subscription.status) {
      case 'active':
        return { label: 'Activ', tone: 'ok' }
      case 'past_due':
        return { label: 'Plată restantă', tone: 'alert' }
      case 'canceling':
        return subscription.made >= subscription.total ? { label: 'Ultima lună', tone: 'warn' } : { label: 'Anulat, se oprește', tone: 'warn' }
      case 'completed':
        return { label: 'Încheiat', tone: 'muted' }
      default:
        return { label: 'Oprit', tone: 'muted' }
    }
  }
  if (order.status === 'cancelled') return { label: 'Anulată', tone: 'muted' }
  return envelopes.length && envelopes.every((e) => FINAL.includes(e.state)) ? { label: 'Finalizată', tone: 'muted' } : { label: 'În livrare', tone: 'ok' }
}

function reorderFor(order: Order, line: Line, variant: string, subscription: SubscriptionView | null, envelopes: EnvelopeView[]): OrderView['reorder'] {
  if (order.paymentStatus !== 'paid') return null
  const href = (v: string) => `/comanda?linie=${line}&varianta=${v}`
  if (subscription) return subscription.status === 'completed' || subscription.status === 'canceled' ? { href: href('anual-recurent'), label: 'Începe un abonament nou' } : null
  const left = envelopes.filter((e) => !FINAL.includes(e.state)).length
  if (variant === 'anual-integral') return left <= 2 ? { href: href('anual-integral'), label: 'Comandă încă 12 luni' } : null
  return left === 0 ? { href: href('lunar'), label: 'Comandă din nou' } : null
}
