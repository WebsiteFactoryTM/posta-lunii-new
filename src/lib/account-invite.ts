/**
 * Invitația în cont trimisă de mână, din fișa clientului (admin → Clienți).
 *
 * Clienții de dinainte de lansarea contului NU primesc invitația în bloc (decizie
 * 22.12): contul și-l face fiecare la prima conectare. Butonul acoperă cazul în
 * care cineva cere ajutor sau proprietara vrea să invite un client anume.
 *
 * - doar cu contul pornit pe site (`CHECKOUT_ONSITE=1`), altfel linkul ar da 404;
 * - doar pentru clienți cu o comandă plătită (fără ea, contul ar fi gol);
 * - „rezervare” atomică pe `login_invite_sent_at`: un dublu-click nu trimite de două
 *   ori; dacă emailul nu pleacă, data revine la cea dinainte;
 * - se poate retrimite (după un minut): clientul a pierdut emailul.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { Customer } from '@/payload-types'

import { accountInviteEmail } from './email'
import { notifyCustomer } from './notify'
import { checkoutOnsite } from './site-texts'

export type InviteOutcome = { status: 'sent'; sentAt: string; to: string } | { status: 'not-sent'; reason: string }

const rowsOf = (result: unknown) => ((result as { rows?: Record<string, unknown>[] }).rows ?? [])

export async function sendAccountInvite(payload: Payload, customerId: number): Promise<InviteOutcome> {
  if (!checkoutOnsite()) return { status: 'not-sent', reason: 'Contul clientului nu e pornit încă pe site: linkul din email nu ar duce nicăieri.' }
  if (!process.env.RESEND_API_KEY) return { status: 'not-sent', reason: 'Emailurile nu sunt configurate (RESEND_API_KEY).' }

  let customer: Customer
  try {
    customer = (await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true })) as Customer
  } catch {
    return { status: 'not-sent', reason: 'Clientul nu mai există.' }
  }
  if (!customer.email) return { status: 'not-sent', reason: 'Clientul nu are adresă de email.' }

  const paid = rowsOf(
    await payload.db.drizzle.execute(sql`
      SELECT 1 FROM "orders"
      WHERE ("customer_id" = ${customer.id} OR lower("email") = ${customer.email.toLowerCase()}) AND "payment_status" IN ('paid', 'refunded')
      LIMIT 1
    `),
  ).length
  if (!paid) return { status: 'not-sent', reason: 'Clientul nu are nicio comandă plătită: contul lui ar fi gol.' }

  // Rezervarea: data veche se întoarce din același UPDATE, ca să poată fi pusă la loc dacă emailul nu pleacă.
  const claimed = rowsOf(
    await payload.db.drizzle.execute(sql`
      UPDATE "customers" c SET "login_invite_sent_at" = now()
      FROM (SELECT "id", "login_invite_sent_at" AS "previous" FROM "customers" WHERE "id" = ${customer.id} FOR UPDATE) old
      WHERE c."id" = old."id" AND (old."previous" IS NULL OR old."previous" < now() - interval '1 minute')
      RETURNING old."previous" AS "previous", c."login_invite_sent_at" AS "sentAt"
    `),
  )[0]
  if (!claimed) return { status: 'not-sent', reason: 'Invitația tocmai a fost trimisă. Așteaptă un minut înainte de a o retrimite.' }

  const sent = await notifyCustomer(
    payload,
    customer.email,
    accountInviteEmail({ name: customer.name, email: customer.email, subscriber: customer.customerType === 'abonat' }),
    'invitație cont (din admin)',
  )
  if (!sent) {
    const previous = claimed.previous ? new Date(claimed.previous as string | Date).toISOString() : null
    await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_invite_sent_at" = ${previous}::timestamptz WHERE "id" = ${customer.id}`)
    return { status: 'not-sent', reason: 'Emailul nu a putut fi trimis. Încearcă din nou peste câteva minute.' }
  }
  payload.logger.info(`[posta-lunii] invitație în cont trimisă din admin clientului ${customer.id}`)
  return { status: 'sent', sentAt: new Date(claimed.sentAt as string | Date).toISOString(), to: customer.email }
}
