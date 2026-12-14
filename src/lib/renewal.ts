import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { Order } from '@/payload-types'

import { envelopesOf } from './account-view'
import { editionLabel, editionOf, firstEditionFor } from './editions'
import { renewalReminderEmail } from './email'
import { notifyCustomer } from './notify'
import { orderFirstEdition } from './records'
import { checkoutOnsite } from './site-texts'

/**
 * Reamintirea dinaintea ultimei luni (D-23, F4-6): un email cald, o singură
 * dată pe perioadă de abonament (marcajul `renewalReminderSentAt`, revendicat
 * atomic; prelungirea îl golește, ca reamintirea să vină și înaintea
 * următorului final).
 *
 * - Abonament lunar: la plata penultimă (a 11-a din 12), din webhook.
 * - Integral: când se pregătește penultimul plic, dintr-un cron zilnic.
 */

/** Trimite reamintirea, dacă nu a plecat deja. Întoarce `true` doar dacă a trimis-o acum. */
export async function sendRenewalReminder(payload: Payload, order: Order): Promise<boolean> {
  // Linkurile din email duc în cont și la /comanda: înainte de lansare (checkout-ul de pe site oprit) nu pleacă nimic.
  if (!checkoutOnsite()) return false
  if (order.variant !== 'anual-recurent' && order.variant !== 'anual-integral') return false
  if (!order.email) return false
  const claimed = await payload.db.drizzle.execute(sql`
    UPDATE "orders" SET "renewal_reminder_sent_at" = now(), "updated_at" = now()
    WHERE "id" = ${order.id} AND "renewal_reminder_sent_at" IS NULL
    RETURNING "id"
  `)
  if (((claimed as { rows?: unknown[] }).rows?.length ?? 0) !== 1) return false

  const lastEdition = editionLabel(editionOf(orderFirstEdition(order), envelopesOf(order)))
  const sent = await notifyCustomer(
    payload,
    order.email,
    renewalReminderEmail({
      name: order.name,
      email: order.email.trim().toLowerCase(),
      reference: order.reference,
      line: order.productLine === 'posta-secreta' ? 'posta-secreta' : 'posta-lunii',
      variant: order.variant,
      lastEdition,
      monthly: order.monthlyAmount ?? order.amount ?? null,
    }),
    'reamintirea dinaintea ultimei luni',
  )
  // Fără Resend (local) sau cu o eroare de trimitere: marcajul se scoate, ca să se poată relua.
  if (!sent && process.env.RESEND_API_KEY) {
    await payload.db.drizzle.execute(sql`UPDATE "orders" SET "renewal_reminder_sent_at" = NULL WHERE "id" = ${order.id}`)
    return false
  }
  return sent
}

/** Abonamentul lunar: la plata penultimă, dacă abonamentul merge mai departe (nu e anulat). */
export const reminderDueForPayment = (order: Pick<Order, 'variant' | 'envelopesTotal' | 'subscriptionStatus'>, sequence: number) =>
  order.variant === 'anual-recurent' && sequence === envelopesOf(order) - 1 && (order.subscriptionStatus ?? 'active') === 'active'

/** Integralul: penultimul plic e în pregătire acum (sau ultimul, dacă reamintirea a întârziat). */
export function integralReminderDue(order: Pick<Order, 'variant' | 'envelopesTotal' | 'firstEdition' | 'createdAt'>, now: Date): boolean {
  if (order.variant !== 'anual-integral') return false
  const total = envelopesOf(order)
  const current = firstEditionFor(now)
  const first = orderFirstEdition(order as Order)
  return editionOf(first, total - 1) <= current && current <= editionOf(first, total)
}

/** Cronul zilnic: reamintirile pentru integrale. */
export async function runIntegralReminders(payload: Payload, now = new Date()) {
  if (!checkoutOnsite()) return { skipped: 'checkout-ul de pe site e oprit (CHECKOUT_ONSITE)' }
  const candidates = await payload.find({
    collection: 'orders',
    where: {
      and: [{ variant: { equals: 'anual-integral' } }, { paymentStatus: { equals: 'paid' } }, { status: { not_equals: 'cancelled' } }, { renewalReminderSentAt: { exists: false } }],
    },
    // Cele mai vechi întâi: ele ajung la penultimul plic. (Sortarea implicită, cele mai noi întâi, le-ar fi lăsat pe dinafară peste 500.)
    sort: 'createdAt',
    limit: 2000,
    depth: 0,
    overrideAccess: true,
  })
  let sent = 0
  for (const order of candidates.docs as Order[]) {
    if (integralReminderDue(order, now) && (await sendRenewalReminder(payload, order))) sent++
  }
  return { checked: candidates.docs.length, sent }
}
