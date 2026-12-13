/**
 * Clientul SmartBill (Faza 3): emiterea facturii și PDF-ul ei. Doar pe server.
 *
 * - Contul este cel real (D-15): nu există mediu de test. `SMARTBILL_DRY_RUN=1`
 *   (implicit) construiește factura fără apel de emitere; `SMARTBILL_ENABLED=1`
 *   pornește emiterea automată (la cutover, F5-3).
 * - Autentificare HTTP Basic `email:token`. Corp JSON.
 * - **HTTP 200 nu înseamnă succes:** erorile de business vin în `errorText`.
 * - Numerele de factură au 4 cifre („0073”): PDF-ul se cere cu numărul exact.
 */

const BASE_URL = 'https://ws.smartbill.ro/SBORO/api'
const TIMEOUT_MS = 20_000

const clean = (value: string | undefined) => (value ?? '').trim().replace(/^['"]|['"]$/g, '')

export const smartbillSettings = () => ({
  email: clean(process.env.SMARTBILL_EMAIL),
  token: clean(process.env.SMARTBILL_TOKEN),
  cif: clean(process.env.SMARTBILL_CIF),
  series: clean(process.env.SMARTBILL_SERIES) || 'AS',
})

export const smartbillEnabled = () => clean(process.env.SMARTBILL_ENABLED) === '1'
export const smartbillDryRun = () => clean(process.env.SMARTBILL_DRY_RUN) !== '0'
export const smartbillConfigured = () => {
  const s = smartbillSettings()
  return Boolean(s.email && s.token && s.cif)
}

/**
 * `uncertain`: nu știm dacă factura s-a emis (timeout, 5xx, conexiune căzută
 * după trimitere). Nu se reîncearcă automat: riscul e o factură dublă.
 * `retryable`: sigur nu s-a emis, dar eroarea e trecătoare (conexiune refuzată).
 */
export class SmartBillError extends Error {
  constructor(
    message: string,
    readonly kind: 'business' | 'uncertain' | 'retryable',
    readonly status = 0,
  ) {
    super(message)
  }
}

/** Codul erorii de rețea (`ECONNREFUSED`, `UND_ERR_SOCKET`, …), din `error.cause` la `fetch`. */
function errorCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause
  return typeof cause?.code === 'string' ? cause.code : undefined
}

/** Erorile la care cererea sigur n-a ajuns la SmartBill. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])
const notSent = (error: unknown) => NOT_SENT.has(errorCode(error) ?? '')

const authHeader = () => {
  const s = smartbillSettings()
  return `Basic ${Buffer.from(`${s.email}:${s.token}`).toString('base64')}`
}

/** Mesajul din corp (`errorText`), fără HTML. */
export function describeSmartBillError(body: unknown): string {
  if (!body || typeof body !== 'object') return typeof body === 'string' ? body.slice(0, 300) : ''
  const record = body as Record<string, unknown>
  if (typeof record.errorText === 'string' && record.errorText.trim()) return record.errorText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const errors = record.errors
  if (Array.isArray(errors) && errors.length) return errors.map((e) => (e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e))).join('; ')
  return ''
}

export type IssuedInvoice = { series: string; number: string; warning?: string }

/** `POST /invoice/v2`. Aruncă `SmartBillError`; nu se apelează în simulare. */
export async function issueSmartBillInvoice(body: unknown): Promise<IssuedInvoice> {
  if (!smartbillConfigured()) throw new SmartBillError('SmartBill nu e configurat (SMARTBILL_EMAIL / TOKEN / CIF).', 'business')
  let response: Response
  try {
    response = await fetch(`${BASE_URL}/invoice/v2`, {
      method: 'POST',
      headers: { Authorization: authHeader(), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    // Sigur netrimisă doar dacă conexiunea nici nu s-a deschis (refuz, DNS). Orice
    // altceva (timeout, conexiune închisă după trimitere) poate însemna o factură emisă.
    if (notSent(error)) throw new SmartBillError(`SmartBill nu poate fi contactat: ${errorCode(error) ?? (error as Error).message}`, 'retryable')
    throw new SmartBillError(
      `SmartBill nu a răspuns (${errorCode(error) ?? (error instanceof Error ? error.name : 'eroare')}); factura poate fi emisă. Verifică în SmartBill.`,
      'uncertain',
    )
  }

  const text = await response.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text.slice(0, 300)
  }
  const errorText = describeSmartBillError(json)
  const result = (json && typeof json === 'object' ? json : null) as { series?: string; number?: string } | null
  // Un număr în răspuns înseamnă factură emisă, chiar dacă vine și cu un mesaj.
  if (response.ok && result?.number) return { series: result.series || smartbillSettings().series, number: String(result.number), warning: errorText || undefined }
  if (response.status === 429) throw new SmartBillError('SmartBill limitează cererile (429); se reîncearcă mai târziu.', 'retryable', 429)
  if (response.status >= 500) throw new SmartBillError(`SmartBill a răspuns ${response.status}${errorText ? `: ${errorText}` : ''}; verifică în SmartBill dacă factura s-a emis.`, 'uncertain', response.status)
  if (!response.ok || errorText) throw new SmartBillError(errorText || `SmartBill a răspuns ${response.status}.`, 'business', response.status)
  throw new SmartBillError('SmartBill a răspuns fără număr de factură; verifică în SmartBill.', 'uncertain', response.status)
}

/** `GET /invoice/pdf` — PDF-ul facturii. Eroarea vine ca JSON pe aceeași rută. */
export async function smartbillInvoicePdf(series: string, number: string): Promise<Uint8Array> {
  const url = new URL(`${BASE_URL}/invoice/pdf`)
  url.search = new URLSearchParams({ cif: smartbillSettings().cif, seriesname: series, number }).toString()
  const response = await fetch(url, {
    headers: { Authorization: authHeader(), Accept: 'application/octet-stream' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const bytes = new Uint8Array(await response.arrayBuffer())
  const isPdf = bytes.length > 4 && new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-'
  if (!response.ok || !isPdf) {
    let detail = ''
    try {
      detail = describeSmartBillError(JSON.parse(new TextDecoder().decode(bytes)))
    } catch {
      detail = `HTTP ${response.status}`
    }
    throw new SmartBillError(`PDF-ul facturii ${series} ${number} nu a putut fi descărcat: ${detail || `HTTP ${response.status}`}`, 'retryable', response.status)
  }
  return bytes
}
