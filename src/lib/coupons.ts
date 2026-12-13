import type { Payload } from 'payload'
import Stripe from 'stripe'

import type { Coupon } from '@/payload-types'

import { type ProductLine, type VariantKey } from './checkout'
import { type Discount } from './pricing'
import { hasStripeKey, stripeApi, stripeLivemode } from './stripe-api'
import { planProductId, shippingProductIds, type StripeDiscount } from './stripe-checkout'

/**
 * Cupoanele (codurile de reducere de pe `/comanda`). Se creează în admin
 * (colecția `coupons`) și, la salvare, se creează și în Stripe: un cupon
 * (reducerea, restrânsă la produsele planului — și ale transportului, dacă
 * „Se aplică și transportului”) și un cod promoțional (ce scrie clientul).
 *
 * - Baza de date e sursa: site-ul caută codul aici, apoi întreabă Stripe doar
 *   câte utilizări a avut. Codurile create direct în Stripe nu merg pe site.
 * - Stripe nu permite schimbarea unui cupon după creare. În admin, condițiile
 *   devin needitabile după salvare; un cod se poate doar dezactiva (sau șterge).
 * - Un cupon creat cu cheia de test nu există în contul live: `livemode`
 *   păstrează contul în care a fost creat.
 */

export const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,39}$/

export const normalizeCouponCode = (code: string) => code.trim().toUpperCase().replace(/\s+/g, '')

export type CouponKind = 'free-month' | 'percent' | 'amount'

/** Câmpurile unui cupon de care depind reducerea și regulile lui. */
export type CouponTerms = Pick<
  Coupon,
  'code' | 'kind' | 'percentOff' | 'amountOff' | 'duration' | 'includeShipping' | 'lines' | 'variants' | 'firstOrderOnly' | 'maxRedemptions' | 'expiresAt'
> & { active?: boolean | null; livemode?: boolean | null }

const LINE_NAMES: Record<ProductLine, string> = { 'posta-lunii': 'Poșta Lunii', 'posta-secreta': 'Poșta Secretă' }
const VARIANT_NAMES: Record<VariantKey, string> = {
  lunar: 'un singur plic',
  'anual-recurent': 'abonamentul cu plată lunară',
  'anual-integral': 'abonamentul plătit integral',
}

const ALL_LINES: ProductLine[] = ['posta-lunii', 'posta-secreta']
const ALL_VARIANTS: VariantKey[] = ['lunar', 'anual-recurent', 'anual-integral']

/** Liniile și variantele la care se aplică (prima lună gratuită: doar abonamentul lunar). */
export function couponTargets(c: Pick<CouponTerms, 'kind' | 'lines' | 'variants'>): { lines: ProductLine[]; variants: VariantKey[] } {
  const lines = c.lines?.length ? (c.lines as ProductLine[]) : ALL_LINES
  const variants: VariantKey[] = c.kind === 'free-month' ? ['anual-recurent'] : c.variants?.length ? (c.variants as VariantKey[]) : ALL_VARIANTS
  return { lines, variants }
}

/** Reducerea, în forma folosită de `priceOrder`. */
export function couponDiscount(c: CouponTerms): Discount {
  const free = c.kind === 'free-month'
  return {
    code: c.code,
    percentOff: free ? 100 : c.kind === 'percent' ? (c.percentOff ?? null) : null,
    amountOff: !free && c.kind === 'amount' ? (c.amountOff ?? null) : null,
    duration: free ? 'once' : c.duration === 'forever' ? 'forever' : 'once',
    includeShipping: Boolean(c.includeShipping),
  }
}

/** Numele din Stripe (apare pe pagina de plată și pe factura Stripe), max. 40 de caractere. */
export function couponName(c: CouponTerms): string {
  const shipping = c.includeShipping ? ' + transport' : ''
  if (c.kind === 'free-month') return `Prima lună gratuită${shipping}`
  const value = c.kind === 'percent' ? `${c.percentOff}%` : `${c.amountOff} lei`
  return `Reducere ${value}${shipping}`.slice(0, 40)
}

/** De ce nu se poate folosi codul la comanda dată (null = se poate). Nu atinge Stripe. */
export function couponRefusal(c: CouponTerms, order: { line: ProductLine; variant: VariantKey }, now: Date, livemode: boolean): string | null {
  if (!c.active || Boolean(c.livemode) !== livemode) return 'Codul nu există sau a expirat.'
  if (c.expiresAt && endOfDayBucharest(c.expiresAt).getTime() < now.getTime()) return 'Codul a expirat.'
  const { lines, variants } = couponTargets(c)
  if (!lines.includes(order.line)) return `Codul e doar pentru ${lines.map((l) => LINE_NAMES[l]).join(' și ')}.`
  if (!variants.includes(order.variant)) return `Codul se aplică doar la ${variants.map((v) => VARIANT_NAMES[v]).join(' sau ')}.`
  return null
}

// ---------------------------------------------------------------------------
// Data de expirare: „valabil până la” = sfârșitul acelei zile, ora României
// ---------------------------------------------------------------------------

function bucharestOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Bucharest',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime()
}

/** 23:59:59 (ora României) a zilei calendaristice din `iso`, citită tot în ora României. */
export function endOfDayBucharest(iso: string): Date {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(iso))
    .split('-')
    .map(Number)
  const nextMidnightAsUtc = Date.UTC(y, m - 1, d + 1)
  return new Date(nextMidnightAsUtc - bucharestOffsetMs(new Date(nextMidnightAsUtc)) - 1000)
}

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

export class CouponStripeError extends Error {}

function stripeMessage(error: unknown, code: string): string {
  if (error instanceof Stripe.errors.StripeError) {
    if (/already exists/i.test(error.message)) return `În Stripe există deja un cod activ ${code}. Alege alt cod.`
    return `Stripe a refuzat codul: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

/** Creează cuponul și codul promoțional în Stripe. La eroare nu rămâne nimic pe jumătate. */
export async function createStripeCoupon(c: CouponTerms): Promise<{ stripeCouponId: string; stripePromotionCodeId: string; livemode: boolean }> {
  if (!hasStripeKey()) throw new CouponStripeError('Stripe nu e configurat (STRIPE_SECRET_KEY), deci codul nu poate fi creat.')
  const discount = couponDiscount(c)
  const { lines, variants } = couponTargets(c)

  const products = new Set<string>()
  try {
    for (const line of lines) for (const variant of variants) products.add(await planProductId(line, variant))
    if (discount.includeShipping) for (const id of await shippingProductIds()) products.add(id)
  } catch (error) {
    throw new CouponStripeError(`Produsele din Stripe nu au putut fi citite: ${error instanceof Error ? error.message : String(error)}`)
  }

  const stripe = stripeApi()
  let coupon: Stripe.Coupon
  try {
    coupon = await stripe.coupons.create({
      name: couponName(c),
      ...(discount.percentOff ? { percent_off: discount.percentOff } : { amount_off: Math.round((discount.amountOff ?? 0) * 100), currency: 'ron' }),
      duration: discount.duration === 'forever' ? 'forever' : 'once',
      applies_to: { products: [...products] },
      metadata: { sursa: 'admin posta-lunii', cod: c.code },
    })
  } catch (error) {
    throw new CouponStripeError(stripeMessage(error, c.code))
  }

  try {
    const promo = await stripe.promotionCodes.create({
      promotion: { type: 'coupon', coupon: coupon.id },
      code: c.code,
      ...(c.maxRedemptions ? { max_redemptions: c.maxRedemptions } : {}),
      ...(c.expiresAt ? { expires_at: Math.floor(endOfDayBucharest(c.expiresAt).getTime() / 1000) } : {}),
      ...(c.firstOrderOnly ? { restrictions: { first_time_transaction: true } } : {}),
      metadata: { sursa: 'admin posta-lunii' },
    })
    return { stripeCouponId: coupon.id, stripePromotionCodeId: promo.id, livemode: promo.livemode }
  } catch (error) {
    await stripe.coupons.del(coupon.id).catch(() => undefined)
    throw new CouponStripeError(stripeMessage(error, c.code))
  }
}

/** Activează / dezactivează codul promoțional în Stripe (cuponul rămâne: comenzile vechi îl folosesc). */
export async function setStripeCouponActive(c: Pick<Coupon, 'stripePromotionCodeId' | 'livemode' | 'code'>, active: boolean): Promise<'updated' | 'skipped'> {
  if (!c.stripePromotionCodeId || !hasStripeKey() || Boolean(c.livemode) !== stripeLivemode()) return 'skipped'
  try {
    await stripeApi().promotionCodes.update(c.stripePromotionCodeId, { active })
    return 'updated'
  } catch (error) {
    throw new CouponStripeError(stripeMessage(error, c.code))
  }
}

// ---------------------------------------------------------------------------
// Validarea pe site
// ---------------------------------------------------------------------------

export type PromotionResult = { ok: true; discount: StripeDiscount } | { ok: false; error: string }

const UNAVAILABLE = 'Codurile de reducere nu pot fi verificate acum. Încearcă din nou mai târziu.'

/** Codul scris de client → reducerea, dacă se poate aplica comenzii. */
export async function findCoupon(payload: Payload, rawCode: string, order: { line: ProductLine; variant: VariantKey }): Promise<PromotionResult> {
  if (!hasStripeKey()) return { ok: false, error: UNAVAILABLE }
  const code = normalizeCouponCode(rawCode)
  const { docs } = await payload.find({ collection: 'coupons', where: { code: { equals: code } }, limit: 1, depth: 0, overrideAccess: true })
  const coupon = docs[0]
  if (!coupon?.stripePromotionCodeId) return { ok: false, error: 'Codul nu există sau a expirat.' }

  const refusal = couponRefusal(coupon, order, new Date(), stripeLivemode())
  if (refusal) return { ok: false, error: refusal }

  // Limita de utilizări o ține Stripe (o numără la fiecare plată reușită).
  const promo = await stripeApi().promotionCodes.retrieve(coupon.stripePromotionCodeId)
  if (!promo.active) return { ok: false, error: 'Codul nu există sau a expirat.' }
  if (promo.max_redemptions && promo.times_redeemed >= promo.max_redemptions) return { ok: false, error: 'Codul a fost deja folosit de numărul maxim de ori.' }

  return { ok: true, discount: { ...couponDiscount(coupon), promotionCodeId: promo.id, firstTimeOnly: Boolean(coupon.firstOrderOnly) } }
}
