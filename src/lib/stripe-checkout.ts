import type Stripe from 'stripe'

import type { CheckoutRef, ProductLine, VariantKey } from './checkout'
import { encodeCheckoutRef } from './checkout'
import { PLAN_PRICE, SHIPPING_FEE, type DeliveryMethod, type Discount, type OrderPrice } from './pricing'
import { hasStripeKey, stripeApi } from './stripe-api'

/**
 * Sesiunea Stripe Checkout pentru comenzile făcute pe site (`/comanda`) și
 * validarea codurilor de reducere. Doar pe server.
 *
 * - Planurile folosesc prețurile Stripe existente; transportul are prețuri
 *   proprii (recurent la abonament, unic cu cantitate 1 sau 12 în rest):
 *   Sameday la adresă, Sameday la easybox și internațional.
 * - Înainte de prima sesiune, sumele prețurilor din Stripe se compară cu
 *   `PLAN_PRICE` / `SHIPPING_FEE`: un preț schimbat într-o parte și nu în
 *   cealaltă ar face ca suma afișată să difere de cea încasată.
 * - Abonamentul nu se oprește singur din Checkout (`subscription_data` nu are
 *   `cancel_at`): oprirea după a 12-a plată o face webhook-ul (`invoice.paid`).
 */

// Accesul static (process.env.NUME), ca Next să le poată citi.
const PLAN_PRICES: Record<ProductLine, Record<VariantKey, string | undefined>> = {
  'posta-lunii': {
    lunar: process.env.STRIPE_PRICE_PL_LUNAR,
    'anual-recurent': process.env.STRIPE_PRICE_PL_RECURENT,
    'anual-integral': process.env.STRIPE_PRICE_PL_INTEGRAL,
  },
  'posta-secreta': {
    lunar: process.env.STRIPE_PRICE_PS_O_LUNA,
    'anual-recurent': process.env.STRIPE_PRICE_PS_LUNAR,
    'anual-integral': process.env.STRIPE_PRICE_PS_INTEGRAL,
  },
}

/** Prețurile planurilor (live sau test, după cheie): recunosc sesiunile noastre în contul comun. */
export const planPriceIds = () =>
  new Set(
    Object.values(PLAN_PRICES)
      .flatMap((byVariant) => Object.values(byVariant))
      .filter((id): id is string => Boolean(id)),
  )

const SHIPPING_PRICES = {
  sameday: { monthly: process.env.STRIPE_PRICE_TRANSPORT_SAMEDAY_LUNAR, once: process.env.STRIPE_PRICE_TRANSPORT_SAMEDAY_UNIC },
  easybox: { monthly: process.env.STRIPE_PRICE_TRANSPORT_EASYBOX_LUNAR, once: process.env.STRIPE_PRICE_TRANSPORT_EASYBOX_UNIC },
  international: { monthly: process.env.STRIPE_PRICE_TRANSPORT_INTL_LUNAR, once: process.env.STRIPE_PRICE_TRANSPORT_INTL_UNIC },
}

const SHIPPING_ENV: Record<keyof typeof SHIPPING_PRICES, string> = { sameday: 'SAMEDAY', easybox: 'EASYBOX', international: 'INTL' }

const PLAN_ENV: Record<ProductLine, Record<VariantKey, string>> = {
  'posta-lunii': { lunar: 'STRIPE_PRICE_PL_LUNAR', 'anual-recurent': 'STRIPE_PRICE_PL_RECURENT', 'anual-integral': 'STRIPE_PRICE_PL_INTEGRAL' },
  'posta-secreta': { lunar: 'STRIPE_PRICE_PS_O_LUNA', 'anual-recurent': 'STRIPE_PRICE_PS_LUNAR', 'anual-integral': 'STRIPE_PRICE_PS_INTEGRAL' },
}

function shippingPrice(method: DeliveryMethod, recurring: boolean): { id?: string; env: string } | null {
  if (!SHIPPING_FEE[method]) return null
  const kind = method === 'posta-international' ? 'international' : method === 'sameday-easybox' ? 'easybox' : 'sameday'
  const env = `STRIPE_PRICE_TRANSPORT_${SHIPPING_ENV[kind]}_${recurring ? 'LUNAR' : 'UNIC'}`
  return { id: SHIPPING_PRICES[kind][recurring ? 'monthly' : 'once'], env }
}

/** Variabilele care lipsesc pentru comanda dată (gol = se poate plăti). */
export function missingCheckoutConfig(price: OrderPrice): string[] {
  const missing: string[] = []
  if (!hasStripeKey()) missing.push('STRIPE_SECRET_KEY')
  if (!PLAN_PRICES[price.line][price.variant]) missing.push(PLAN_ENV[price.line][price.variant])
  const shipping = shippingPrice(price.method, price.recurring)
  if (shipping && !shipping.id) missing.push(shipping.env)
  return missing
}

export class CheckoutConfigError extends Error {}

/** Toate metodele de plată acceptate de Stripe ca „excluse”, în afară de card (lista din API, 12.2026). */
const NON_CARD_PAYMENT_METHODS: Stripe.Checkout.SessionCreateParams.ExcludedPaymentMethodType[] = [
  'acss_debit', 'affirm', 'afterpay_clearpay', 'alipay', 'alma', 'amazon_pay', 'au_becs_debit', 'bacs_debit', 'bancontact', 'billie',
  'bizum', 'blik', 'boleto', 'cashapp', 'crypto', 'customer_balance', 'eps', 'fpx', 'giropay', 'grabpay', 'ideal', 'kakao_pay',
  'klarna', 'konbini', 'kr_card', 'mb_way', 'mobilepay', 'multibanco', 'naver_pay', 'nz_bank_account', 'oxxo', 'p24', 'pay_by_bank',
  'payco', 'paynow', 'paypal', 'paypay', 'payto', 'pix', 'promptpay', 'revolut_pay', 'samsung_pay', 'satispay', 'scalapay',
  'sepa_debit', 'sequra', 'sofort', 'sunbit', 'swish', 'twint', 'upi', 'us_bank_account', 'wechat_pay', 'wero', 'zip',
]

// ---------------------------------------------------------------------------
// Verificarea prețurilor din Stripe (o dată la 10 minute per instanță)
// ---------------------------------------------------------------------------

type PriceInfo = { product: string; unitAmount: number; recurring: boolean }
const priceCache = new Map<string, { at: number; info: PriceInfo }>()

async function priceInfo(id: string): Promise<PriceInfo> {
  const cached = priceCache.get(id)
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.info
  const price = await stripeApi().prices.retrieve(id)
  const info = {
    product: typeof price.product === 'string' ? price.product : price.product.id,
    unitAmount: (price.unit_amount ?? 0) / 100,
    recurring: Boolean(price.recurring),
  }
  priceCache.set(id, { at: Date.now(), info })
  return info
}

/** Neconcordanțele dintre prețurile din Stripe și cele afișate pe site. */
async function priceMismatches(price: OrderPrice): Promise<string[]> {
  const problems: string[] = []
  const planId = PLAN_PRICES[price.line][price.variant]!
  const plan = await priceInfo(planId)
  if (plan.unitAmount !== PLAN_PRICE[price.variant]) problems.push(`planul ${planId}: ${plan.unitAmount} lei în Stripe, ${PLAN_PRICE[price.variant]} pe site`)
  if (plan.recurring !== price.recurring) problems.push(`planul ${planId}: tipul (recurent/unic) diferă`)
  const shipping = shippingPrice(price.method, price.recurring)
  if (shipping?.id) {
    const info = await priceInfo(shipping.id)
    if (info.unitAmount !== SHIPPING_FEE[price.method]) problems.push(`transportul ${shipping.id}: ${info.unitAmount} lei în Stripe, ${SHIPPING_FEE[price.method]} pe site`)
    if (info.recurring !== price.recurring) problems.push(`transportul ${shipping.id}: tipul (recurent/unic) diferă`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// Coduri de reducere (cupoanele se gestionează în admin, vezi `coupons.ts`)
// ---------------------------------------------------------------------------

export type StripeDiscount = Discount & {
  promotionCodeId: string
  /** „Doar la prima comandă”: Stripe o verifică după clientul Stripe, noi și după email. */
  firstTimeOnly: boolean
}

/** Produsul Stripe al planului (cuponul se restrânge la produse, nu la prețuri). */
export async function planProductId(line: ProductLine, variant: VariantKey): Promise<string> {
  const id = PLAN_PRICES[line][variant]
  if (!id) throw new CheckoutConfigError(`Lipsește ${PLAN_ENV[line][variant]}`)
  return (await priceInfo(id)).product
}

/** Produsele Stripe ale transportului (Sameday la adresă și la easybox, internațional), pentru cupoanele care includ transportul. */
export async function shippingProductIds(): Promise<string[]> {
  const ids = Object.values(SHIPPING_PRICES).flatMap((prices) => [prices.monthly, prices.once])
  if (ids.some((id) => !id)) throw new CheckoutConfigError('Lipsesc prețurile de transport (STRIPE_PRICE_TRANSPORT_*)')
  const products = await Promise.all(ids.map(async (id) => (await priceInfo(id!)).product))
  return [...new Set(products)]
}

// ---------------------------------------------------------------------------
// Sesiunea
// ---------------------------------------------------------------------------

export type SessionInput = {
  orderId: number
  reference: string
  price: OrderPrice
  email: string
  stripeCustomerId?: string | null
  discount?: StripeDiscount | null
  ref: CheckoutRef
  siteUrl: string
}

export async function createCheckoutSession(input: SessionInput): Promise<{ id: string; url: string }> {
  const { price } = input
  const missing = missingCheckoutConfig(price)
  if (missing.length) throw new CheckoutConfigError(`Lipsesc: ${missing.join(', ')}`)
  const mismatches = await priceMismatches(price)
  if (mismatches.length) throw new CheckoutConfigError(`Prețurile din Stripe nu corespund site-ului: ${mismatches.join('; ')}`)

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: PLAN_PRICES[price.line][price.variant]!, quantity: 1 }]
  const shippingLine = price.lines.find((l) => l.kind === 'shipping')
  const shipping = shippingPrice(price.method, price.recurring)
  if (shippingLine && shipping?.id) lineItems.push({ price: shipping.id, quantity: shippingLine.quantity })

  // `transport` = cât din prima plată e transport: webhook-ul îl scade din valoarea raportată la Meta (D-22).
  const metadata = {
    orderId: String(input.orderId),
    reference: input.reference,
    linie: price.line,
    varianta: price.variant,
    livrare: price.method,
    transport: String(price.shippingDue),
  }
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: price.recurring ? 'subscription' : 'payment',
    // Doar card, cu Apple Pay și Google Pay (portofele pe card); fără Klarna, Link și altele (decizie 13.12).
    // Metodele se aleg în Dashboard pentru tot contul (comun cu Handmade Threads), deci le excludem aici.
    excluded_payment_method_types: NON_CARD_PAYMENT_METHODS,
    wallet_options: { link: { display: 'never' } },
    line_items: lineItems,
    ...(input.stripeCustomerId ? { customer: input.stripeCustomerId } : { customer_email: input.email }),
    client_reference_id: encodeCheckoutRef({ ...input.ref, line: price.line, variant: price.variant }),
    metadata,
    locale: 'ro',
    success_url: `${input.siteUrl}/multumim?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${input.siteUrl}/comanda?linie=${price.line}&varianta=${price.variant}&anulat=1`,
    ...(input.discount ? { discounts: [{ promotion_code: input.discount.promotionCodeId }] } : {}),
    ...(price.recurring
      ? { subscription_data: { metadata, description: `${input.reference} — 12 luni` } }
      : {
          customer_creation: input.stripeCustomerId ? undefined : 'always',
          payment_intent_data: { metadata, description: input.reference },
        }),
  }

  let session: Stripe.Checkout.Session
  try {
    session = await stripeApi().checkout.sessions.create(params, { idempotencyKey: `checkout-order-${input.orderId}` })
  } catch (error) {
    // Clientul Stripe salvat nu mai există (șters, sau din alt mediu: live ↔ test): plata merge pe email.
    const stripeError = error as { code?: string; param?: string }
    if (!input.stripeCustomerId || stripeError.code !== 'resource_missing' || stripeError.param !== 'customer') throw error
    const withoutCustomer = { ...params }
    delete withoutCustomer.customer
    session = await stripeApi().checkout.sessions.create(
      {
        ...withoutCustomer,
        customer_email: input.email,
        ...(params.mode === 'payment' ? { customer_creation: 'always' as const } : {}),
      },
      { idempotencyKey: `checkout-order-${input.orderId}-email` },
    )
  }
  if (!session.url) throw new Error('Stripe nu a întors adresa paginii de plată.')
  return { id: session.id, url: session.url }
}
