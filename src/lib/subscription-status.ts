/**
 * Starea comenzii după abonamentul din Stripe. Modul pur (testat în
 * `subscription-status.test.ts`), folosit de webhook, de cont și de import.
 */
import type { Order } from '@/payload-types'

type SubscriptionStatus = NonNullable<Order['subscriptionStatus']>

export type SubscriptionTiming = { status: string; cancel_at?: number | null; cancel_at_period_end?: boolean | null; start_date?: number | null }

/**
 * O dată de oprire pusă manual la ~12 luni de la început (câteva abonamente vechi):
 * încheierea obișnuită după a 12-a plată, nu o anulare. Doar `cancel_at` fără
 * `cancel_at_period_end`: o anulare obișnuită din luna 13+ a unui abonament
 * prelungit are și ea `cancel_at` departe de început, dar e o anulare.
 */
export const plannedEnd = (subscription: Omit<SubscriptionTiming, 'status'>) =>
  Boolean(!subscription.cancel_at_period_end && subscription.cancel_at && subscription.start_date && subscription.cancel_at - subscription.start_date >= 330 * 86_400)

/** Starea comenzii după abonamentul din Stripe. O încheiere planificată (`plannedEnd`) rămâne „activ”. */
export function statusOf(subscription: SubscriptionTiming): SubscriptionStatus {
  if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') return 'canceled'
  if (subscription.status === 'past_due' || subscription.status === 'unpaid') return 'past_due'
  if (subscription.cancel_at_period_end || (subscription.cancel_at && !plannedEnd(subscription))) return 'canceling'
  return 'active'
}
