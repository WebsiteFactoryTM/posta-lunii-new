import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { newUnsubscribeToken, type NewsletterTransition } from './newsletter'

/**
 * Scrierea stării newsletterului pe client, din server (comanda, contul, linkul
 * de dezabonare). O singură instrucțiune SQL, cu condiția stării de plecare în
 * `WHERE`: idempotentă și sigură la cereri simultane (două livrări ale aceluiași
 * eveniment Stripe nu se calcă pe picioare). Din admin, schimbarea trece prin
 * hook-ul colecției (`collections/Customers.ts`), care pune aceleași date.
 */

const rowsOf = (result: unknown) => ((result as { rows?: unknown[] }).rows ?? []) as unknown[]

/** `true` dacă starea s-a schimbat acum; `false` dacă clientul nu era într-o stare de plecare permisă. */
export async function writeNewsletterStatus(payload: Payload, customerId: number, transition: NewsletterTransition): Promise<boolean> {
  const set =
    transition.status === 'subscribed'
      ? sql`"newsletter_status" = 'subscribed', "newsletter_source" = ${transition.source ?? null}, "newsletter_subscribed_at" = now(), "newsletter_unsubscribed_at" = NULL`
      : sql`"newsletter_status" = 'unsubscribed', "newsletter_unsubscribed_at" = now()`
  const from = sql.join(transition.from.map((status) => sql`${status}`), sql`, `)
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "customers" SET ${set}, "updated_at" = now()
    WHERE "id" = ${customerId} AND coalesce("newsletter_status"::text, 'none') IN (${from})
    RETURNING "id"
  `)
  return rowsOf(result).length > 0
}

/** Tokenul pentru linkul de dezabonare, dacă lipsește (clienți creați înainte de F6 sau din admin). */
export async function ensureUnsubscribeToken(payload: Payload, customerId: number): Promise<void> {
  await payload.db.drizzle.execute(
    sql`UPDATE "customers" SET "newsletter_unsubscribe_token" = ${newUnsubscribeToken()} WHERE "id" = ${customerId} AND "newsletter_unsubscribe_token" IS NULL`,
  )
}
