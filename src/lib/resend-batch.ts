import type { NewsletterMessage } from './newsletter-email'

/**
 * Trimiterea newsletterului prin API-ul Resend (F6), direct, fără adaptorul de
 * email al Payload (acela trimite câte un email pe cerere).
 *
 * Reguli din documentația Resend (14.12.2026):
 * - `POST /emails/batch`: cel mult 100 de emailuri pe cerere; `headers` și
 *   `tags` merg, atașamentele nu. Răspuns: `{ data: [{ id }] }`, în ordinea mesajelor.
 * - `Idempotency-Key` (≤ 256 caractere) e păstrat 24 de ore: aceeași cheie cu
 *   același conținut întoarce rezultatul primei cereri, fără a retrimite;
 *   cu alt conținut → 409 `invalid_idempotent_request`; cerere încă în lucru
 *   → 409 `concurrent_idempotent_requests`.
 * - Limita implicită: 10 cereri pe secundă pe cont; peste ea, 429 cu `retry-after`.
 *   Cotele zilnice / lunare: tot 429, cu `daily_quota_exceeded` / `monthly_quota_exceeded`.
 */

export const RESEND_BATCH_LIMIT = 100
const API = 'https://api.resend.com'
const TIMEOUT_MS = 20_000

export type SendOutcome =
  /** Acceptat de Resend; `ids` în ordinea mesajelor. */
  | { kind: 'sent'; ids: string[] }
  /** Prea multe cereri: nu a plecat nimic; se poate reîncerca după pauză. */
  | { kind: 'rate-limited'; retryAfterMs: number }
  /** Cota zilnică / lunară a contului e atinsă: nu a plecat nimic. */
  | { kind: 'quota'; message: string }
  /** Cheie sau domeniu greșit: nu a plecat nimic și nu are rost să reîncercăm. */
  | { kind: 'auth'; message: string }
  /** Date respinse (de ex. o adresă greșită în lot): nu a plecat nimic. */
  | { kind: 'invalid'; message: string }
  /** O cerere cu aceeași cheie e încă în lucru la Resend. */
  | { kind: 'busy' }
  /** Cheia a mai fost folosită cu alt conținut: rezultatul primei cereri nu se mai poate afla. */
  | { kind: 'key-conflict'; message: string }
  /** Rețea, timeout, 5xx: poate a plecat, poate nu. Se reia cu aceeași cheie. */
  | { kind: 'uncertain'; message: string }

type ErrorBody = { name?: string; message?: string; error?: string } | null

/** Răspunsul Resend → ce facem mai departe. Pur, testat. */
export function classifyResendResponse(status: number, body: unknown, retryAfter: string | null, expected: number): SendOutcome {
  if (status >= 200 && status < 300) {
    const data = (body as { data?: unknown; id?: unknown } | null)?.data
    const list = Array.isArray(data) ? data : (body as { id?: unknown } | null)?.id ? [body] : []
    const ids = list.map((item) => (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id : ''))
    return { kind: 'sent', ids: ids.length === expected ? ids : Array.from({ length: expected }, (_, i) => ids[i] ?? '') }
  }
  const error = body as ErrorBody
  const name = error?.name ?? ''
  const message = (error?.message || error?.error || `Resend a răspuns ${status}`).slice(0, 300)
  if (status === 429) {
    if (/quota/.test(name)) return { kind: 'quota', message }
    const seconds = Number(retryAfter)
    return { kind: 'rate-limited', retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 60) * 1000 : 1000 }
  }
  if (status === 409) return name === 'concurrent_idempotent_requests' ? { kind: 'busy' } : { kind: 'key-conflict', message }
  if (status === 401 || status === 403) return { kind: 'auth', message }
  if (status === 400 || status === 422) return { kind: 'invalid', message }
  return { kind: 'uncertain', message }
}

async function post(path: string, body: unknown, key: string, expected: number): Promise<SendOutcome> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return { kind: 'auth', message: 'Lipsește RESEND_API_KEY.' }
  try {
    const response = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const parsed = await response.json().catch(() => null)
    return classifyResendResponse(response.status, parsed, response.headers.get('retry-after'), expected)
  } catch (error) {
    return { kind: 'uncertain', message: error instanceof Error ? error.message : String(error) }
  }
}

/** Ce folosește trimiterea; în teste și local (fără Resend) se înlocuiește. */
export type NewsletterTransport = {
  /** `true` = nu pleacă nimic (dezvoltare fără `RESEND_API_KEY`); campania e marcată „Simulare”. */
  dryRun: boolean
  batch: (messages: NewsletterMessage[], key: string) => Promise<SendOutcome>
  one: (message: NewsletterMessage, key: string) => Promise<SendOutcome>
}

export const resendTransport: NewsletterTransport = {
  dryRun: false,
  batch: (messages, key) => post('/emails/batch', messages, key, messages.length),
  one: (message, key) => post('/emails', message, key, 1),
}

/** Fără `RESEND_API_KEY`: emailurile doar se numără în log (ca restul emailurilor în dezvoltare). */
export const logTransport: NewsletterTransport = {
  dryRun: true,
  batch: async (messages, key) => {
    console.info(`[posta-lunii] newsletter (fără RESEND_API_KEY, netrimis): lotul ${key}, ${messages.length} emailuri, „${messages[0]?.subject ?? ''}”`)
    return { kind: 'sent', ids: messages.map((_, i) => `simulat-${key}-${i}`) }
  },
  one: async (message, key) => {
    console.info(`[posta-lunii] newsletter (fără RESEND_API_KEY, netrimis): ${key}, „${message.subject}”`)
    return { kind: 'sent', ids: [`simulat-${key}`] }
  },
}

export const defaultTransport = (): NewsletterTransport => (process.env.RESEND_API_KEY ? resendTransport : logTransport)
