import { createHmac, randomInt, timingSafeEqual } from 'crypto'

import { CODE_LENGTH } from './account-limits'

/**
 * Contul clientului (F4-1): codurile de conectare și sesiunea din cookie.
 * Modul pur (fără bază de date, fără Next), testat în `account-token.test.ts`.
 *
 * - Codul are 6 cifre, e valabil 10 minute, se poate încerca de 5 ori și se
 *   păstrează doar ca amprentă HMAC legată de client.
 * - Sesiunea e un cookie semnat (HMAC-SHA256), fără tabel de sesiuni:
 *   `<client>.<versiune>.<expiră>.<semnătură>`. „Ieși din cont” crește versiunea
 *   clientului, deci toate cookie-urile vechi devin invalide.
 * - Cheia se derivă din `PAYLOAD_SECRET`: nicio variabilă nouă de administrat.
 */

export * from './account-limits'

export const SESSION_COOKIE = 'pl_cont'
export const SESSION_DAYS = 30

/** Cheia contului, derivată din secretul aplicației (altă cheie decât a adminului). */
export function accountKey(secret: string | undefined): Buffer {
  if (!secret) throw new Error('PAYLOAD_SECRET lipsește: contul clientului nu poate semna sesiuni.')
  return createHmac('sha256', secret).update('posta-lunii/cont/v1').digest()
}

export const newLoginCode = () => String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0')

/** Doar cifrele, ca un cod lipit cu spații („123 456”) să meargă. */
export const normalizeCode = (raw: unknown) => (typeof raw === 'string' ? raw.replace(/\D/g, '').slice(0, CODE_LENGTH) : '')

const hmac = (key: Buffer, value: string) => createHmac('sha256', key).update(value).digest()

/** Amprenta codului, legată de client: același cod nu e valabil pentru altcineva. */
export const hashLoginCode = (key: Buffer, customerId: number, code: string) => hmac(key, `code:${customerId}:${code}`).toString('hex')

export function codeMatches(key: Buffer, customerId: number, code: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || code.length !== CODE_LENGTH) return false
  const expected = Buffer.from(hashLoginCode(key, customerId, code), 'hex')
  const stored = Buffer.from(storedHash, 'hex')
  return stored.length === expected.length && timingSafeEqual(stored, expected)
}

export type SessionClaims = { customerId: number; version: number; expiresAt: number }

const signature = (key: Buffer, body: string) => hmac(key, `session:${body}`).toString('base64url')

export function signSession(key: Buffer, claims: SessionClaims): string {
  const body = `${claims.customerId}.${claims.version}.${claims.expiresAt}`
  return `${body}.${signature(key, body)}`
}

/** Cookie-ul valid și neexpirat → clientul și versiunea; altfel `null`. `now` în secunde. */
export function verifySession(key: Buffer, token: string | null | undefined, now: number): SessionClaims | null {
  if (!token || token.length > 200) return null
  const parts = token.split('.')
  if (parts.length !== 4) return null
  const [id, version, expires, sig] = parts
  if (![id, version, expires].every((part) => /^\d{1,12}$/.test(part))) return null
  const expected = Buffer.from(signature(key, `${id}.${version}.${expires}`))
  const given = Buffer.from(sig)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const claims = { customerId: Number(id), version: Number(version), expiresAt: Number(expires) }
  return claims.expiresAt > now && claims.customerId > 0 ? claims : null
}

/**
 * Unde merge clientul după conectare: doar pagini din cont (`/cont…`), fără
 * redirecționări spre alte site-uri (`//exemplu.ro`, `/cont/../`, `https:`).
 */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null
  if (!/^\/cont(\/[A-Za-z0-9-]+)*\/?$/.test(raw)) return null
  return raw
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const cleanEmail = (raw: unknown) => (typeof raw === 'string' ? raw.trim().toLowerCase().slice(0, 200) : '')
export const isEmail = (value: string) => EMAIL_RE.test(value)
