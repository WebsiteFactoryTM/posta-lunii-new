import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import type { Customer } from '@/payload-types'

import {
  accountKey,
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MINUTES,
  codeMatches,
  CODES_PER_HOUR,
  hashLoginCode,
  newLoginCode,
  RESEND_COOLDOWN_SECONDS,
} from './account-token'
import { loginCodeEmail } from './email'
import { notifyCustomer } from './notify'
import { upsertCustomer } from './records'
import { absoluteUrl } from './site'

/**
 * Conectarea în cont (F4-1), partea cu baza de date. Toate verificările care
 * contează (pauza dintre coduri, limita pe oră, încercările) sunt condiții în
 * aceeași instrucțiune SQL care scrie: două cereri simultane nu le pot ocoli.
 */

const key = () => accountKey(process.env.PAYLOAD_SECRET)

type Row = Record<string, unknown>
const rowsOf = (result: unknown) => ((result as { rows?: Row[] }).rows ?? []) as Row[]

/**
 * Clientul care se poate conecta cu acest email: cel din `customers` sau, dacă
 * lipsește (comenzi vechi, de dinaintea colecției), unul creat acum din ultima
 * comandă plătită. Fără comandă plătită nu există cont.
 */
export async function customerForLogin(payload: Payload, email: string): Promise<Customer | null> {
  const found = await payload.find({ collection: 'customers', where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true })
  if (found.docs[0]) return found.docs[0] as Customer
  const latest = rowsOf(
    await payload.db.drizzle.execute(sql`
      SELECT "name", "phone", "delivery_country" AS "country", "stripe_customer_id" AS "stripeCustomerId"
      FROM "orders"
      WHERE lower("email") = ${email} AND "payment_status" IN ('paid', 'refunded')
      ORDER BY "created_at" DESC LIMIT 1
    `),
  )[0]
  if (!latest) return null
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
  return upsertCustomer(payload, { email, name: text(latest.name), phone: text(latest.phone), country: text(latest.country), stripeCustomerId: text(latest.stripeCustomerId) })
}

export type CodeRequest =
  /** Trimis — sau nimic de trimis (email necunoscut): pentru client arată la fel. */
  | { status: 'sent' }
  | { status: 'cooldown'; retryInSeconds: number }
  | { status: 'limited' }
  | { status: 'failed' }

export async function requestLoginCode(payload: Payload, email: string, options: { next?: string | null } = {}): Promise<CodeRequest> {
  const customer = await customerForLogin(payload, email)
  if (!customer) {
    payload.logger.info('[posta-lunii] cont: cod cerut pentru un email fără comenzi (nu se trimite nimic)')
    return { status: 'sent' }
  }

  const code = newLoginCode()
  const claimed = rowsOf(
    await payload.db.drizzle.execute(sql`
      UPDATE "customers" SET
        "login_code_hash" = ${hashLoginCode(key(), customer.id, code)},
        "login_code_expires_at" = now() + make_interval(mins => ${CODE_TTL_MINUTES}),
        "login_code_attempts" = 0,
        "login_code_sent_at" = now(),
        "login_send_count" = CASE WHEN "login_send_window_start" IS NULL OR "login_send_window_start" < now() - interval '1 hour' THEN 1 ELSE coalesce("login_send_count", 0) + 1 END,
        "login_send_window_start" = CASE WHEN "login_send_window_start" IS NULL OR "login_send_window_start" < now() - interval '1 hour' THEN now() ELSE "login_send_window_start" END
      WHERE "id" = ${customer.id}
        AND ("login_code_sent_at" IS NULL OR "login_code_sent_at" < now() - make_interval(secs => ${RESEND_COOLDOWN_SECONDS}))
        AND ("login_send_window_start" IS NULL OR "login_send_window_start" < now() - interval '1 hour' OR coalesce("login_send_count", 0) < ${CODES_PER_HOUR})
      RETURNING "id"
    `),
  )

  if (!claimed.length) {
    const state = rowsOf(
      await payload.db.drizzle.execute(sql`
        SELECT ceil(extract(epoch FROM "login_code_sent_at" + make_interval(secs => ${RESEND_COOLDOWN_SECONDS}) - now())) AS "wait"
        FROM "customers" WHERE "id" = ${customer.id}
      `),
    )[0]
    const wait = Number(state?.wait ?? 0)
    return wait > 0 ? { status: 'cooldown', retryInSeconds: wait } : { status: 'limited' }
  }

  const link = absoluteUrl(`/cont?${new URLSearchParams({ email, cod: code, ...(options.next ? { dupa: options.next } : {}) })}`)
  if (!process.env.RESEND_API_KEY && process.env.NODE_ENV !== 'production') {
    // Doar local, fără Resend: codul în consolă, ca să se poată testa conectarea.
    payload.logger.info(`[posta-lunii] cont (dezvoltare): codul pentru ${email} este ${code}`)
  }
  const sent = await notifyCustomer(payload, customer.email, loginCodeEmail({ code, link, minutes: CODE_TTL_MINUTES, name: customer.name }), 'codul de conectare')
  if (!sent && process.env.RESEND_API_KEY) {
    // Emailul n-a plecat: clientul poate cere imediat altul, fără să aștepte pauza.
    await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_code_sent_at" = NULL, "login_code_hash" = NULL WHERE "id" = ${customer.id}`)
    return { status: 'failed' }
  }
  return { status: 'sent' }
}

export type CodeCheck = { status: 'ok'; customerId: number; version: number } | { status: 'wrong'; attemptsLeft: number | null } | { status: 'expired' }

export async function verifyLoginCode(payload: Payload, email: string, code: string): Promise<CodeCheck> {
  const found = await payload.find({ collection: 'customers', where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true })
  const customer = found.docs[0] as Customer | undefined
  if (!customer) return { status: 'wrong', attemptsLeft: null }

  // Încercarea se numără înainte de comparație: cererile simultane nu primesc încercări în plus.
  const attempt = rowsOf(
    await payload.db.drizzle.execute(sql`
      UPDATE "customers" SET "login_code_attempts" = coalesce("login_code_attempts", 0) + 1
      WHERE "id" = ${customer.id} AND "login_code_hash" IS NOT NULL AND "login_code_expires_at" > now()
        AND coalesce("login_code_attempts", 0) < ${CODE_MAX_ATTEMPTS}
      RETURNING "login_code_hash" AS "hash", "login_code_attempts" AS "attempts"
    `),
  )[0]
  if (!attempt) return { status: 'expired' }

  const hash = String(attempt.hash)
  if (!codeMatches(key(), customer.id, code, hash)) {
    const left = CODE_MAX_ATTEMPTS - Number(attempt.attempts)
    return left > 0 ? { status: 'wrong', attemptsLeft: left } : { status: 'expired' }
  }

  // Codul se consumă o singură dată, chiar dacă același cod ajunge de două ori simultan.
  const used = rowsOf(
    await payload.db.drizzle.execute(sql`
      UPDATE "customers" SET "login_code_hash" = NULL, "login_code_expires_at" = NULL, "login_last_login_at" = now()
      WHERE "id" = ${customer.id} AND "login_code_hash" = ${hash}
      RETURNING coalesce("login_session_version", 0) AS "version"
    `),
  )[0]
  if (!used) return { status: 'expired' }
  return { status: 'ok', customerId: customer.id, version: Number(used.version) }
}

/** Toate sesiunile clientului devin invalide (la „Ieși din cont”). */
export async function bumpSessionVersion(payload: Payload, customerId: number) {
  await payload.db.drizzle.execute(sql`
    UPDATE "customers" SET "login_session_version" = coalesce("login_session_version", 0) + 1 WHERE "id" = ${customerId}
  `)
}
