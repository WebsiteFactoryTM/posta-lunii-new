/**
 * Importul comenzilor de dinainte de site (F1-6), partea pură: din exportul
 * Stripe (`scripts/stripe-export.mjs`) → achizițiile Poștei Lunii și ale Poștei
 * Secrete, cu plățile, rambursările și plicurile lor. Scrierile în bază le face
 * `src/seed/import-legacy.ts`; în Stripe nu se scrie nimic (D-24).
 */
import type { ProductLine, VariantKey } from './checkout'
import { addMonths } from './editions'
import { ENVELOPES } from './pricing'

/** Produsele live (inventarul F0-3). Celelalte (Handmade Threads, contul e comun) se ignoră. */
export const LEGACY_PRODUCTS: Record<string, { line: ProductLine; variant: VariantKey }> = {
  prod_VNsQRMyLroew8Y: { line: 'posta-lunii', variant: 'lunar' },
  prod_VNsRR73qWtewOC: { line: 'posta-lunii', variant: 'anual-recurent' },
  prod_VNsS91CVNdUZOc: { line: 'posta-lunii', variant: 'anual-integral' },
  prod_VX1oBn4AmKnyxg: { line: 'posta-secreta', variant: 'lunar' },
  prod_VX1ov1V3GCR9kJ: { line: 'posta-secreta', variant: 'anual-recurent' },
  prod_VX1mfOaf8jvgKk: { line: 'posta-secreta', variant: 'anual-integral' },
}

// ---------------------------------------------------------------------------
// Forma exportului (doar câmpurile folosite)
// ---------------------------------------------------------------------------

type Id = string | { id: string } | null | undefined

export type ExportAddress = {
  line1?: string | null
  line2?: string | null
  city?: string | null
  state?: string | null
  postal_code?: string | null
  country?: string | null
}

type Price = { product: Id; unit_amount?: number | null }

export type ExportSession = {
  id: string
  mode: string
  created: number
  livemode: boolean
  amount_total?: number | null
  currency?: string | null
  customer?: Id
  payment_intent?: Id
  invoice?: Id
  subscription?: Id
  customer_details?: { email?: string | null; name?: string | null; phone?: string | null; address?: ExportAddress | null } | null
  collected_information?: { shipping_details?: { name?: string | null; address?: ExportAddress | null } | null } | null
  shipping_details?: { name?: string | null; address?: ExportAddress | null } | null
  line_items?: { data: Array<{ price: Price; quantity?: number | null }> }
}

export type ExportSubscription = {
  id: string
  status: string
  created: number
  start_date: number
  customer: Id
  cancel_at?: number | null
  cancel_at_period_end?: boolean
  livemode: boolean
  items: { data: Array<{ price: Price }> }
}

export type ExportInvoice = {
  id: string
  billing_reason?: string | null
  amount_paid: number
  currency: string
  created: number
  livemode: boolean
  subscription?: Id
  parent?: { subscription_details?: { subscription?: Id } | null } | null
  status_transitions?: { paid_at?: number | null } | null
}

export type ExportInvoicePayment = { invoice: Id; status: string; payment?: { type?: string; payment_intent?: Id } | null }

export type ExportRefund = { id: string; amount: number; status: string; created: number; payment_intent?: Id }

export type ExportCustomer = {
  id: string
  email?: string | null
  name?: string | null
  phone?: string | null
  address?: ExportAddress | null
  shipping?: { name?: string | null; phone?: string | null; address?: ExportAddress | null } | null
}

export type StripeExport = {
  sessions: ExportSession[]
  subscriptions: ExportSubscription[]
  invoices: ExportInvoice[]
  invoicePayments: ExportInvoicePayment[]
  refunds: ExportRefund[]
  customers: ExportCustomer[]
}

const idOf = (value: Id) => (value == null ? null : typeof value === 'string' ? value : value.id)

// ---------------------------------------------------------------------------
// Achizițiile
// ---------------------------------------------------------------------------

export type LegacyPayment = {
  /** Cheia plății, ca în webhook: factura la abonamente, altfel plata (`pi_…`). */
  key: string
  invoiceId: string | null
  paymentIntentId: string | null
  sequence: number
  kind: 'initial' | 'renewal'
  amount: number
  currency: string
  paidAt: Date
  refunded: number
  refundedAt: Date | null
}

export type LegacyPurchase = {
  sessionId: string | null
  subscription: ExportSubscription | null
  line: ProductLine
  variant: VariantKey
  createdAt: Date
  stripeCustomerId: string | null
  email: string | null
  name: string | null
  phone: string | null
  shippingName: string | null
  address: ExportAddress | null
  /** Prețul planului pe o plată (lei). */
  unitAmount: number | null
  payments: LegacyPayment[]
}

const productOf = (items: Array<{ price: Price }> | undefined) => {
  for (const item of items ?? []) {
    const known = LEGACY_PRODUCTS[idOf(item.price.product) ?? '']
    if (known) return { ...known, unitAmount: item.price.unit_amount ?? null }
  }
  return null
}

const invoiceSubscription = (invoice: ExportInvoice) => idOf(invoice.parent?.subscription_details?.subscription) ?? idOf(invoice.subscription)

/** Achizițiile Poștei Lunii / Poștei Secrete din export: sesiunile încheiate și abonamentele create fără sesiune. */
export function legacyPurchases(data: StripeExport): LegacyPurchase[] {
  const intentOfInvoice = new Map<string, string>()
  for (const item of data.invoicePayments) {
    const invoice = idOf(item.invoice)
    const intent = item.payment?.type === 'payment_intent' ? idOf(item.payment.payment_intent) : null
    if (invoice && intent && item.status === 'paid') intentOfInvoice.set(invoice, intent)
  }
  const refundsOf = new Map<string, { amount: number; at: number }>()
  for (const refund of data.refunds) {
    const intent = idOf(refund.payment_intent)
    if (!intent || refund.status !== 'succeeded') continue
    const sum = refundsOf.get(intent) ?? { amount: 0, at: 0 }
    refundsOf.set(intent, { amount: sum.amount + refund.amount, at: Math.max(sum.at, refund.created) })
  }
  const withRefund = (payment: Omit<LegacyPayment, 'refunded' | 'refundedAt'>): LegacyPayment => {
    const refund = payment.paymentIntentId ? refundsOf.get(payment.paymentIntentId) : undefined
    return { ...payment, refunded: (refund?.amount ?? 0) / 100, refundedAt: refund ? new Date(refund.at * 1000) : null }
  }

  const subscriptions = new Map(data.subscriptions.map((sub) => [sub.id, sub]))
  const invoicesOf = (subscriptionId: string) =>
    data.invoices
      .filter((invoice) => invoiceSubscription(invoice) === subscriptionId && invoice.livemode)
      .sort((a, b) => (a.status_transitions?.paid_at ?? a.created) - (b.status_transitions?.paid_at ?? b.created))
  const subscriptionPayments = (subscriptionId: string): LegacyPayment[] =>
    invoicesOf(subscriptionId).map((invoice, index) =>
      withRefund({
        key: invoice.id,
        invoiceId: invoice.id,
        paymentIntentId: intentOfInvoice.get(invoice.id) ?? null,
        sequence: index + 1,
        kind: invoice.billing_reason === 'subscription_create' ? 'initial' : 'renewal',
        amount: invoice.amount_paid / 100,
        currency: invoice.currency,
        paidAt: new Date((invoice.status_transitions?.paid_at ?? invoice.created) * 1000),
      }),
    )

  const purchases: LegacyPurchase[] = []
  const covered = new Set<string>()
  for (const session of data.sessions) {
    if (!session.livemode) continue
    const product = productOf(session.line_items?.data)
    if (!product) continue
    const subscriptionId = idOf(session.subscription)
    const subscription = subscriptionId ? (subscriptions.get(subscriptionId) ?? null) : null
    if (subscriptionId) covered.add(subscriptionId)
    const shipping = session.collected_information?.shipping_details ?? session.shipping_details ?? null
    const details = session.customer_details ?? {}
    const intent = idOf(session.payment_intent)
    const invoice = idOf(session.invoice)
    purchases.push({
      sessionId: session.id,
      subscription,
      ...product,
      createdAt: new Date(session.created * 1000),
      stripeCustomerId: idOf(session.customer),
      email: details.email ?? null,
      name: details.name ?? shipping?.name ?? null,
      phone: details.phone ?? null,
      shippingName: shipping?.name ?? details.name ?? null,
      address: shipping?.address ?? details.address ?? null,
      payments:
        session.mode === 'subscription' && subscriptionId
          ? subscriptionPayments(subscriptionId)
          : [
              withRefund({
                key: intent ?? invoice ?? session.id,
                invoiceId: invoice,
                paymentIntentId: intent,
                sequence: 1,
                kind: 'initial',
                amount: (session.amount_total ?? 0) / 100,
                currency: session.currency ?? 'ron',
                paidAt: new Date(session.created * 1000),
              }),
            ],
    })
  }

  // Abonamentele create direct în Stripe (fără sesiune): datele vin de pe clientul Stripe.
  const customers = new Map(data.customers.map((customer) => [customer.id, customer]))
  for (const subscription of data.subscriptions) {
    if (covered.has(subscription.id) || !subscription.livemode) continue
    const product = productOf(subscription.items.data)
    if (!product) continue
    const customer = customers.get(idOf(subscription.customer) ?? '') ?? null
    purchases.push({
      sessionId: null,
      subscription,
      ...product,
      createdAt: new Date(subscription.start_date * 1000),
      stripeCustomerId: idOf(subscription.customer),
      email: customer?.email ?? null,
      name: customer?.name ?? customer?.shipping?.name ?? null,
      phone: customer?.phone ?? customer?.shipping?.phone ?? null,
      shippingName: customer?.shipping?.name ?? customer?.name ?? null,
      address: customer?.shipping?.address ?? customer?.address ?? null,
      payments: subscriptionPayments(subscription.id),
    })
  }
  return purchases.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

// ---------------------------------------------------------------------------
// Plicurile
// ---------------------------------------------------------------------------

/** Plicurile plătite: 1 la un plic, 12 la integral, câte unul pe plată la abonament. */
export function paidEnvelopes(variant: VariantKey, payments: number, total = ENVELOPES[variant]): number[] {
  const count = variant === 'anual-recurent' ? Math.min(payments, total) : total
  return Array.from({ length: Math.max(count, 0) }, (_, index) => index + 1)
}

/** Plata care a deschis plicul nr. `sequence`: la abonament, plata cu același număr; altfel singura plată. */
export const paymentOfEnvelope = (purchase: Pick<LegacyPurchase, 'variant' | 'payments'>, sequence: number) =>
  purchase.variant === 'anual-recurent' ? purchase.payments.find((payment) => payment.sequence === sequence) : purchase.payments[0]

/**
 * Starea unui plic importat. Plicurile unei plăți rambursate integral sunt anulate.
 * Edițiile până la `lastSent` inclusiv au plecat deja (trimise de mână, înainte de
 * site); restul așteaptă în „Expedițiile lunii”.
 */
export function importedEnvelopeStatus(edition: string, lastSent: string, refundedFully: boolean): 'sent' | 'pending' | 'canceled' {
  if (refundedFully) return 'canceled'
  return edition <= lastSent ? 'sent' : 'pending'
}

/** Ultima ediție trimisă, implicit: cea dinaintea ediției care se pregătește acum. */
export const defaultLastSent = (currentEdition: string) => addMonths(currentEdition, -1)

export const refundedFully = (payment: Pick<LegacyPayment, 'amount' | 'refunded'> | undefined) => Boolean(payment && payment.amount > 0 && payment.refunded >= payment.amount)
