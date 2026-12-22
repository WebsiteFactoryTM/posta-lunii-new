/**
 * Prețul unei comenzi: plan + transport − reducere. O singură funcție, folosită
 * de pagina de comandă, de crearea sesiunii Stripe, de emailuri și de factură,
 * ca suma afișată să fie întotdeauna cea încasată.
 *
 * | Variantă         | Plan            | Poșta Română (RO) | Sameday, la adresă | Sameday, la easybox | Poșta Română, altă țară |
 * | ---------------- | --------------- | ----------------- | ------------------ | ------------------- | ----------------------- |
 * | `lunar`          | 60 lei, o dată  | gratuit           | 20 lei, o dată     | 15 lei, o dată      | 15 lei, o dată          |
 * | `anual-recurent` | 55 lei / lună   | gratuit           | 20 lei / lună      | 15 lei / lună       | 15 lei / lună           |
 * | `anual-integral` | 660 lei, o dată | gratuit           | 240 lei (20×12)    | 180 lei (15×12)     | 180 lei (15×12)         |
 *
 * Reducerea (cuponul) se aplică planului; transportului doar dacă cuponul are
 * „Se aplică și transportului” (`includeShipping`).
 *
 * Modul pur: folosit și în browser, și pe server.
 */

import type { ProductLine, VariantKey } from './checkout'
import { HOME_COUNTRY } from './countries'

export const DELIVERY_METHODS = {
  'posta-romana': 'Poșta Română',
  'sameday-home': 'Sameday, la adresă',
  'sameday-easybox': 'Sameday, la easybox',
  'posta-international': 'Poșta Română, internațional',
} as const

export type DeliveryMethod = keyof typeof DELIVERY_METHODS

export const isDeliveryMethod = (value: unknown): value is DeliveryMethod =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(DELIVERY_METHODS, value)

export const isSameday = (method: DeliveryMethod) => method === 'sameday-home' || method === 'sameday-easybox'

/** Transportul pe plic, în lei. */
export const SHIPPING_FEE: Record<DeliveryMethod, number> = {
  'posta-romana': 0,
  'sameday-home': 20,
  'sameday-easybox': 15,
  'posta-international': 15,
}

/** Prețul planului, în lei, pe ciclu de plată. Aceleași pentru ambele linii. */
export const PLAN_PRICE: Record<VariantKey, number> = {
  lunar: 60,
  'anual-recurent': 55,
  'anual-integral': 660,
}

/** Câte plicuri cuprinde comanda. */
export const ENVELOPES: Record<VariantKey, number> = {
  lunar: 1,
  'anual-recurent': 12,
  'anual-integral': 12,
}

/** Metodele de livrare disponibile într-o țară. */
export function deliveryMethodsFor(country: string): DeliveryMethod[] {
  return country === HOME_COUNTRY ? ['posta-romana', 'sameday-home', 'sameday-easybox'] : ['posta-international']
}

export const isMethodAllowed = (method: DeliveryMethod, country: string) => deliveryMethodsFor(country).includes(method)

/**
 * Reducerea unui cupon: procent sau sumă fixă (în lei), aplicată planului și,
 * cu `includeShipping`, și transportului.
 * `duration` (ca în Stripe): `once` = doar prima plată; `repeating` = primele
 * `durationInMonths` luni; `forever` = fiecare plată. Lipsă = `once`.
 */
export type Discount = {
  code: string
  percentOff?: number | null
  amountOff?: number | null
  duration?: 'once' | 'repeating' | 'forever' | null
  durationInMonths?: number | null
  includeShipping?: boolean | null
}

export type PriceLine = {
  kind: 'plan' | 'shipping' | 'discount'
  name: string
  /** Prețul unitar, în lei (negativ la reducere). */
  unitAmount: number
  quantity: number
  /** `unitAmount × quantity`. */
  total: number
}

export type OrderPrice = {
  line: ProductLine
  variant: VariantKey
  method: DeliveryMethod
  /** `true` doar la `anual-recurent`: Stripe încasează lunar, 12 luni. */
  recurring: boolean
  envelopes: number
  /** Liniile primei plăți (cea de acum). */
  lines: PriceLine[]
  planAmount: number
  shippingAmount: number
  discountAmount: number
  /** Cât se plătește acum. */
  dueNow: number
  /** Cât din plata de acum e transport (după reducere, dacă o atinge). Meta primește `dueNow − shippingDue` (D-22). */
  shippingDue: number
  /** La abonament: cât se plătește în lunile următoare (cu reducerea, dacă ține mai mult de o lună). */
  monthlyAfter: number | null
  /** Câte plăți primesc reducerea (1 = doar cea de acum; 12 = toate). */
  discountedPayments: number
}

const round = (value: number) => Math.round(value * 100) / 100

const PRODUCT_NAMES: Record<ProductLine, string> = { 'posta-lunii': 'Poșta Lunii', 'posta-secreta': 'Poșta Secretă' }

const PLAN_NAMES: Record<VariantKey, string> = {
  lunar: 'un plic',
  'anual-recurent': 'abonament 12 luni, plată lunară',
  'anual-integral': 'abonament 12 luni, plată integrală',
}

export const planName = (line: ProductLine, variant: VariantKey) => `${PRODUCT_NAMES[line]} – ${PLAN_NAMES[variant]}`

export const shippingName = (method: DeliveryMethod) =>
  method === 'posta-international' ? 'Transport internațional (Poșta Română)' : `Transport ${DELIVERY_METHODS[method]}`

export function discountOn(amount: number, discount?: Discount | null): number {
  if (!discount) return 0
  const raw = discount.percentOff ? (amount * discount.percentOff) / 100 : (discount.amountOff ?? 0)
  return round(Math.min(Math.max(raw, 0), amount))
}

export function priceOrder({
  line,
  variant,
  method,
  discount,
}: {
  line: ProductLine
  variant: VariantKey
  method: DeliveryMethod
  discount?: Discount | null
}): OrderPrice {
  const recurring = variant === 'anual-recurent'
  const plan = PLAN_PRICE[variant]
  const fee = SHIPPING_FEE[method]
  // La integral, transportul celor 12 plicuri se plătește acum: 12 × taxa.
  const shippingQuantity = variant === 'anual-integral' ? ENVELOPES[variant] : 1
  const shippingAmount = round(fee * shippingQuantity)
  // Baza reducerii: planul, plus transportul plății de acum dacă cuponul îl include.
  const discountBase = plan + (discount?.includeShipping ? shippingAmount : 0)
  const discountAmount = discountOn(discountBase, discount)
  // Partea de transport din reducere, proporțional (ca Stripe la mai multe produse).
  const shippingDiscount = discount?.includeShipping && discountBase > 0 ? round((discountAmount * shippingAmount) / discountBase) : 0
  const discountedPayments = !discountAmount
    ? 0
    : !recurring || !discount?.duration || discount.duration === 'once'
      ? 1
      : discount.duration === 'forever'
        ? ENVELOPES[variant]
        : Math.min(Math.max(discount.durationInMonths ?? 1, 1), ENVELOPES[variant])

  const lines: PriceLine[] = [{ kind: 'plan', name: planName(line, variant), unitAmount: plan, quantity: 1, total: plan }]
  if (fee > 0) {
    lines.push({ kind: 'shipping', name: shippingName(method), unitAmount: fee, quantity: shippingQuantity, total: shippingAmount })
  }
  if (discountAmount > 0) {
    lines.push({ kind: 'discount', name: `Reducere ${discount!.code}`, unitAmount: -discountAmount, quantity: 1, total: -discountAmount })
  }

  return {
    line,
    variant,
    method,
    recurring,
    envelopes: ENVELOPES[variant],
    lines,
    planAmount: plan,
    shippingAmount,
    discountAmount,
    dueNow: round(plan + shippingAmount - discountAmount),
    shippingDue: round(shippingAmount - shippingDiscount),
    monthlyAfter: recurring ? round(plan + fee - (discountedPayments > 1 ? discountAmount : 0)) : null,
    discountedPayments,
  }
}

/** Reducerea, în cuvinte, fără sume (suma depinde de livrare și apare în sumar). */
export function discountLabel(discount: Discount, variant: VariantKey): string {
  const recurring = variant === 'anual-recurent'
  const shipping = discount.includeShipping ? ', inclusiv transportul' : ''
  if (recurring && discount.percentOff === 100 && (!discount.duration || discount.duration === 'once')) return `prima lună gratuită${shipping}`
  const value = discount.percentOff ? `−${discount.percentOff}%` : `−${discount.amountOff ?? 0} lei`
  const when = !recurring ? '' : discount.duration === 'forever' ? ' la fiecare plată' : discount.duration === 'repeating' ? ` în primele ${discount.durationInMonths ?? 1} luni` : ' la prima plată'
  return `${value}${when}${shipping}`
}

/** „20 lei × 12 luni” pentru integral, „20 lei / lună” pentru abonament, „20 lei” pentru un plic, „Gratuit” fără taxă. */
export function shippingLabel(variant: VariantKey, method: DeliveryMethod): string {
  const fee = SHIPPING_FEE[method]
  if (!fee) return 'Gratuit'
  if (variant === 'anual-integral') return `${fee * ENVELOPES[variant]} lei (${fee} lei × ${ENVELOPES[variant]} luni)`
  if (variant === 'anual-recurent') return `${fee} lei / lună`
  return `${fee} lei`
}
