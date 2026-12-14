import Stripe from 'stripe'

/**
 * Clientul oficial Stripe, pentru tot ce scrie în Stripe sau citește mai mult
 * decât o sesiune: sesiuni de checkout, abonamente, coduri promoționale.
 * (Citirea sesiunii și verificarea semnăturii webhook-ului rămân în `stripe.ts`.)
 */
let client: Stripe | null = null

export function stripeApi(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('STRIPE_SECRET_KEY lipsește.')
  client ??= new Stripe(key, { maxNetworkRetries: 2, timeout: 15_000, appInfo: { name: 'posta-lunii' } })
  return client
}

export const hasStripeKey = () => Boolean(process.env.STRIPE_SECRET_KEY)

/** Cheia e de producție (`sk_live_…` / `rk_live_…`)? Cupoanele create cu o cheie nu există pentru cealaltă. */
export const stripeLivemode = () => /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? '')
