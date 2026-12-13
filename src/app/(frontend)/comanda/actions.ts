'use server'

import { sql } from '@payloadcms/db-postgres'
import { redirect, unstable_rethrow } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import { isProductLine, type ProductLine, type VariantKey } from '@/lib/checkout'
import { parseCheckoutForm, REGION_COUNTRIES, validateCheckout, isVariantKey, type CheckoutErrors, type CheckoutInput } from '@/lib/checkout-form'
import { countryName } from '@/lib/countries'
import { firstEditionFor } from '@/lib/editions'
import { lockerById, type LockerResult } from '@/lib/lockers'
import { notifyAdmin } from '@/lib/notify'
import { newOrderReference } from '@/lib/orders'
import { findCoupon } from '@/lib/coupons'
import { discountLabel, priceOrder, type Discount, type OrderPrice } from '@/lib/pricing'
import { findCounty } from '@/lib/ro-counties'
import { siteUrl } from '@/lib/site'
import { CheckoutConfigError, createCheckoutSession, missingCheckoutConfig, type StripeDiscount } from '@/lib/stripe-checkout'

/**
 * Acțiunile paginii `/comanda`: verificarea codului de reducere și pornirea
 * plății. Prețul se calculează aici, cu aceeași funcție ca în pagină; nimic din
 * browser nu e luat de bun (§4.3).
 */

export type CouponState =
  | { status: 'idle' }
  | { status: 'ok'; discount: Discount; message: string }
  | { status: 'error'; message: string }

/** „Aplică” din câmpul de cod: reducerea, ca pagina să arate sumarul corect. */
export async function checkCoupon(code: string, line: string, variant: string): Promise<CouponState> {
  const clean = code.trim().toUpperCase().slice(0, 40)
  if (!/^[A-Z0-9_-]{2,40}$/.test(clean)) return { status: 'error', message: 'Scrie codul așa cum l-ai primit.' }
  if (!isProductLine(line) || !isVariantKey(variant)) return { status: 'error', message: 'Alege întâi varianta.' }
  try {
    const payload = await getPayload({ config })
    const result = await findCoupon(payload, clean, { line, variant })
    if (!result.ok) return { status: 'error', message: result.error }
    const { code: applied, percentOff, amountOff, duration, durationInMonths, includeShipping } = result.discount
    const discount: Discount = { code: applied, percentOff, amountOff, duration, durationInMonths, includeShipping }
    // Suma reducerii depinde de livrare (când include transportul): o arată sumarul.
    return { status: 'ok', discount, message: `Codul ${applied} a fost aplicat: ${discountLabel(discount, variant)}.` }
  } catch (error) {
    console.error('[posta-lunii] verificarea codului de reducere a eșuat', error)
    return { status: 'error', message: 'Nu am putut verifica acum codul. Încearcă din nou peste un minut.' }
  }
}

export type CheckoutState =
  | { status: 'idle' }
  | { status: 'invalid'; errors: CheckoutErrors; message?: string }
  | { status: 'error'; message: string }

const FB_RE = /^fb\.\d+\.\d+\.[A-Za-z0-9_-]+$/

function deliveryText(input: CheckoutInput, locker: LockerResult | null) {
  if (locker) return [input.name, locker.name, locker.address, [locker.postalCode, locker.city].filter(Boolean).join(' '), locker.county].filter(Boolean).join('\n')
  const county = input.country === 'RO' ? findCounty(input.county)?.name : REGION_COUNTRIES.has(input.country) ? input.county : null
  return [input.name, input.street, input.details, [input.postalCode, input.city].filter(Boolean).join(' '), county, countryName(input.country)]
    .filter(Boolean)
    .join('\n')
}

export async function startCheckout(prev: CheckoutState, form: FormData): Promise<CheckoutState> {
  try {
    return await prepareCheckout(prev, form)
  } catch (error) {
    // `redirect()` spre Stripe aruncă intenționat: trece mai departe.
    unstable_rethrow(error)
    console.error('[posta-lunii] comanda nu a putut fi pornită', error)
    return { status: 'error', message: 'Nu am putut porni plata acum. Încearcă din nou peste un minut; dacă nu merge, scrie-ne și te ajutăm.' }
  }
}

async function prepareCheckout(_prev: CheckoutState, form: FormData): Promise<CheckoutState> {
  const input = parseCheckoutForm(form)
  const errors = validateCheckout(input)
  if (Object.keys(errors).length) return { status: 'invalid', errors }

  const payload = await getPayload({ config })

  let locker: LockerResult | null = null
  if (input.method === 'sameday-easybox') {
    locker = await lockerById(payload, input.lockerId!)
    if (!locker) return { status: 'invalid', errors: { lockerId: 'Easybox-ul ales nu mai este disponibil. Alege altul, te rog.' } }
  }

  let discount: StripeDiscount | null = null
  if (input.coupon) {
    try {
      const result = await findCoupon(payload, input.coupon, { line: input.line, variant: input.variant })
      if (!result.ok) return { status: 'invalid', errors: { coupon: `${result.error} Șterge codul ca să continui fără reducere.` } }
      discount = result.discount
    } catch (error) {
      console.error('[posta-lunii] codul de reducere nu a putut fi verificat la plată', error)
      return { status: 'invalid', errors: { coupon: 'Nu am putut verifica acum codul. Încearcă din nou sau șterge-l ca să continui.' } }
    }
  }

  const price: OrderPrice = priceOrder({ line: input.line, variant: input.variant, method: input.method, discount })
  const missing = missingCheckoutConfig(price)
  if (missing.length) {
    console.error(`[posta-lunii] plata online nu e configurată: lipsesc ${missing.join(', ')}`)
    await notifyAdmin(payload, {
      title: 'Plata online nu pornește',
      intro: 'Un client a ajuns la plată, dar lipsesc setări Stripe. Comanda nu a fost creată.',
      rows: [
        ['Varianta', `${price.line} / ${price.variant} / ${price.method}`],
        ['Lipsesc', missing.join(', ')],
      ],
    })
    return { status: 'error', message: 'Plata online nu este disponibilă chiar acum. Încearcă din nou puțin mai târziu sau scrie-ne și te ajutăm.' }
  }
  const marketing = form.get('marketing') === '1'
  const fbp = String(form.get('fbp') ?? '')
  const fbc = String(form.get('fbc') ?? '')
  const ref = { line: input.line, variant: input.variant, marketing, ...(marketing && FB_RE.test(fbp) ? { fbp } : {}), ...(marketing && FB_RE.test(fbc) ? { fbc } : {}) }

  const existingCustomer = await payload.find({ collection: 'customers', where: { email: { equals: input.email } }, limit: 1, depth: 0, overrideAccess: true })
  const stripeCustomerId = existingCustomer.docs[0]?.stripeCustomerId ?? null

  // „Doar prima comandă”: Stripe verifică doar clientul Stripe pe care i-l dăm; noi verificăm
  // și comenzile plătite cu același email (inclusiv cele vechi, din Payment Links).
  if (discount?.firstTimeOnly) {
    // Fără diferență între majuscule: comenzile din Payment Links păstrează emailul cum l-a scris clientul.
    const previous = await payload.db.drizzle.execute(sql`
      SELECT 1 FROM "orders" WHERE lower("email") = ${input.email} AND "payment_status" IN ('paid', 'refunded') LIMIT 1
    `)
    if ((previous.rows?.length ?? 0) > 0) {
      return { status: 'invalid', errors: { coupon: 'Codul e doar pentru prima comandă, iar pe acest email există deja una. Șterge codul ca să continui.' } }
    }
  }

  const now = new Date()
  const reference = newOrderReference(input.line, now)
  const county = input.country === 'RO' ? findCounty(locker?.county ?? input.county) : null
  const regionCountry = REGION_COUNTRIES.has(input.country)
  const order = await payload.create({
    collection: 'orders',
    overrideAccess: true,
    data: {
      reference,
      status: 'new',
      source: 'site',
      paymentStatus: 'pending',
      productLine: input.line,
      variant: input.variant,
      amount: price.dueNow,
      currency: 'ron',
      planAmount: price.planAmount,
      shippingAmount: price.shippingAmount,
      discountAmount: price.discountAmount,
      couponCode: discount?.code,
      monthlyAmount: price.monthlyAfter ?? undefined,
      name: input.name,
      email: input.email,
      phone: input.phone,
      deliveryMethod: input.method,
      delivery: locker
        ? {
            country: 'RO',
            county: county?.code ?? locker.county ?? undefined,
            city: locker.city ?? undefined,
            postalCode: locker.postalCode ?? undefined,
            pickupPoint: locker.id,
            lockerId: locker.lockerId,
            lockerName: locker.name,
            lockerAddress: locker.address,
          }
        : {
            country: input.country,
            // În afara României, județul are sens doar ca stat / provincie (SUA, Canada).
            county: county?.code ?? (regionCountry ? input.county : undefined),
            city: input.city,
            postalCode: input.postalCode,
            street: input.street,
            details: input.details || undefined,
          },
      shippingAddress: deliveryText(input, locker),
      envelopesTotal: price.envelopes,
      firstEdition: firstEditionFor(now),
      items: price.lines.map((l) => ({ kind: l.kind, name: l.name, quantity: l.quantity, unitAmount: l.unitAmount })),
      meta: { marketingConsent: marketing, fbp: ref.fbp, fbc: ref.fbc },
    },
  })

  let url: string
  try {
    const session = await createCheckoutSession({
      orderId: order.id,
      reference,
      price,
      email: input.email,
      stripeCustomerId,
      discount,
      ref,
      siteUrl,
    })
    await payload.update({ collection: 'orders', id: order.id, data: { stripeSessionId: session.id }, overrideAccess: true })
    url = session.url
  } catch (error) {
    console.error(`[posta-lunii] sesiunea Stripe pentru ${reference} nu a putut fi creată`, error)
    if (error instanceof CheckoutConfigError) {
      await notifyAdmin(payload, {
        title: 'Plata online nu pornește',
        intro: 'Un client a ajuns la plată, dar sesiunea Stripe nu a putut fi creată din cauza configurării.',
        rows: [
          ['Comanda (ciornă)', reference],
          ['Problema', error.message],
        ],
      })
    }
    return { status: 'error', message: 'Nu am putut deschide pagina de plată. Încearcă din nou peste un minut; dacă nu merge, scrie-ne și te ajutăm.' }
  }

  redirect(url)
}

export type InitialCheckout = { line: ProductLine; variant: VariantKey }
