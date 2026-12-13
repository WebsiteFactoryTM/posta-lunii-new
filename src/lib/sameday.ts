/**
 * Clientul Sameday: autentificare, easybox-uri, emiterea și anularea AWB-ului,
 * eticheta PDF. Contul este cel de producție (D-15); `SAMEDAY_DRY_RUN=1`
 * simulează emiterea și anularea, fără apel la curier. Citirile merg mereu.
 *
 * Contract (verificat în PetZaniverse și pe contul nostru):
 * - `POST /api/authenticate` cu `X-Auth-Username` / `X-Auth-Password` → token,
 *   trimis apoi ca `X-AUTH-TOKEN`. La 401 se reautentifică o singură dată.
 * - Listele sunt paginate: `page`, `countPerPage` → `data`, `pages`, `total`.
 * - `POST /api/awb` nu este idempotent la curier: două apeluri = două colete.
 *   Garda împotriva dublei emiteri stă în `awb.ts` (starea expediției).
 */
import { buildAwbForm, type SamedayAwbInput } from './sameday-awb'

const BASE_URL = 'https://api.sameday.ro'
const TIMEOUT_MS = 30_000

export class SamedayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
    /** Cererea poate să fi ajuns la curier (timeout, 5xx, răspuns fără număr): AWB-ul poate exista. */
    readonly uncertain = false,
  ) {
    super(message)
    this.name = 'SamedayError'
  }
}

export const samedayDryRun = () => process.env.SAMEDAY_DRY_RUN !== '0'

export const samedayConfigured = () => Boolean(process.env.SAMEDAY_USERNAME && process.env.SAMEDAY_PASSWORD)

/** Valorile fixe ale contului (vezi STATUS.md). */
export const samedaySettings = () => ({
  pickupPointId: Number(process.env.SAMEDAY_PICKUP_POINT_ID || 0),
  serviceHome: Number(process.env.SAMEDAY_SERVICE_HOME || 7),
  serviceLocker: Number(process.env.SAMEDAY_SERVICE_LOCKER || 15),
  packageType: process.env.SAMEDAY_PACKAGE_TYPE === 'envelope' ? ('envelope' as const) : ('parcel' as const),
  weightKg: Number(process.env.SAMEDAY_WEIGHT_KG || 0.2),
})

let token: { value: string; expiresAt: number } | null = null

async function fetchWithTimeout(url: string, init: RequestInit) {
  return fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text.slice(0, 500)
  }
}

/** `expire_at` („2026-12-23 10:47”) → moment; nesigur → 10 minute. */
function parseExpiry(expireAt: unknown, now = Date.now()) {
  const fallback = now + 10 * 60_000
  if (typeof expireAt !== 'string') return fallback
  const parsed = Date.parse(expireAt.replace(' ', 'T'))
  return Number.isNaN(parsed) || parsed <= now || parsed > now + 24 * 3_600_000 ? fallback : parsed
}

/** O singură autentificare odată: emiterea în lot pornește mai multe cereri deodată. */
let authenticating: Promise<string> | null = null

async function authenticate(): Promise<string> {
  if (token && token.expiresAt - 60_000 > Date.now()) return token.value
  authenticating ??= login().finally(() => {
    authenticating = null
  })
  return authenticating
}

async function login(): Promise<string> {
  if (!samedayConfigured()) throw new SamedayError('Lipsesc SAMEDAY_USERNAME / SAMEDAY_PASSWORD.', 0)

  const response = await fetchWithTimeout(`${BASE_URL}/api/authenticate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Auth-Username': process.env.SAMEDAY_USERNAME!,
      'X-Auth-Password': process.env.SAMEDAY_PASSWORD!,
    },
    body: 'remember_me=true',
  })
  const body = (await readJson(response)) as { token?: string; expire_at?: string } | null
  if (!response.ok || !body?.token) throw new SamedayError(`Autentificarea la Sameday a eșuat (HTTP ${response.status}).`, response.status)
  token = { value: body.token, expiresAt: parseExpiry(body.expire_at) }
  return token.value
}

async function request(path: string, init: RequestInit & { query?: Record<string, string | number> } = {}, retry = true): Promise<Response> {
  const url = new URL(BASE_URL + path)
  for (const [key, value] of Object.entries(init.query ?? {})) url.searchParams.set(key, String(value))
  const response = await fetchWithTimeout(url.toString(), {
    ...init,
    headers: { 'X-AUTH-TOKEN': await authenticate(), Accept: 'application/json', ...(init.headers ?? {}) },
  })
  if (response.status === 401 && retry) {
    token = null
    return request(path, init, false)
  }
  return response
}

async function requestJson<T>(path: string, init: RequestInit & { query?: Record<string, string | number> } = {}): Promise<T> {
  const response = await request(path, init)
  const body = await readJson(response)
  if (!response.ok) throw new SamedayError(`Sameday: ${describeError(body)} (HTTP ${response.status}).`, response.status, body)
  return body as T
}

// ---------------------------------------------------------------------------
// Citiri
// ---------------------------------------------------------------------------

export type SamedayLocker = {
  lockerId: number
  name: string
  county: string
  city: string
  address: string
  postalCode: string | null
  lat: number | null
  lng: number | null
}

type Page<T> = { data?: T[]; pages?: number; total?: number }

/** Toate easybox-urile (~7.500), în pagini de câte 500. */
export async function listLockers(): Promise<SamedayLocker[]> {
  const lockers: SamedayLocker[] = []
  let page = 1
  let pages = 1
  do {
    const body = await requestJson<Page<SamedayLocker>>('/api/client/lockers', { query: { page, countPerPage: 500 } })
    lockers.push(...(body.data ?? []))
    pages = Number(body.pages ?? 1)
    page++
  } while (page <= pages && page <= 100)
  return lockers
}

type SamedayCity = { id: number; name: string; postalCode?: string | null; county?: { id: number; name: string } }

export type CityMatch =
  | { ok: true; cityId: number; name: string }
  | { ok: false; reason: string; suggestions: string[] }

const foldName = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * Localitatea scrisă de client → ID-ul din nomenclatorul Sameday, în județul
 * dat. Mai multe localități cu același nume în județ (sate) → câștigă cea cu
 * codul poștal al clientului; altfel operatorul alege din sugestii.
 */
export async function resolveCity(countyId: number, city: string, postalCode?: string | null): Promise<CityMatch> {
  const name = city.trim()
  if (!name) return { ok: false, reason: 'localitatea lipsește', suggestions: [] }

  const body = await requestJson<Page<SamedayCity>>('/api/geolocation/city', {
    query: { name, county: countyId, countPerPage: 50 },
  })
  const found = body.data ?? []
  const wanted = foldName(name)
  const exact = found.filter((c) => foldName(c.name) === wanted)
  const pool = exact.length ? exact : found

  if (pool.length === 1) return { ok: true, cityId: pool[0].id, name: pool[0].name }
  if (pool.length > 1 && postalCode) {
    const byCode = pool.filter((c) => c.postalCode?.trim() === postalCode.trim())
    if (byCode.length === 1) return { ok: true, cityId: byCode[0].id, name: byCode[0].name }
  }
  if (exact.length > 1) {
    return {
      ok: false,
      reason: `există ${exact.length} localități „${name}” în județ; corectează codul poștal`,
      suggestions: exact.slice(0, 8).map((c) => `${c.name} (${c.postalCode ?? 'fără cod'})`),
    }
  }
  return {
    ok: false,
    reason: `localitatea „${name}” nu există în nomenclatorul Sameday pentru acest județ`,
    suggestions: found.slice(0, 8).map((c) => c.name),
  }
}

// ---------------------------------------------------------------------------
// AWB
// ---------------------------------------------------------------------------

export type AwbResult = { awbNumber: string; cost: number; dryRun: boolean }

/** `POST /api/awb`. În simulare întoarce un număr fictiv, fără apel. */
export async function createAwb(input: SamedayAwbInput): Promise<AwbResult> {
  const body = buildAwbForm(input)
  if (samedayDryRun()) return { awbNumber: `SIM${Date.now()}`, cost: 0, dryRun: true }

  // Autentificarea separat: o eroare aici sigur nu a emis nimic.
  await authenticate()
  let response: Response
  try {
    response = await request('/api/awb', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  } catch (error) {
    if (error instanceof SamedayError) throw error
    // Timeout sau conexiune căzută după trimitere: Sameday poate să fi creat AWB-ul.
    throw new SamedayError(`Sameday nu a răspuns (${error instanceof Error ? error.message : String(error)}).`, 0, undefined, true)
  }
  const result = (await readJson(response)) as { awbNumber?: string | number; awbCost?: number | string } | null
  if (response.status >= 500 || response.status === 408) {
    throw new SamedayError(`Sameday: ${describeError(result)} (HTTP ${response.status}).`, response.status, result, true)
  }
  if (!response.ok) throw new SamedayError(`Sameday: ${describeError(result)} (HTTP ${response.status}).`, response.status, result)
  if (!result?.awbNumber) throw new SamedayError('Sameday a răspuns fără număr de AWB.', response.status, result, true)
  return { awbNumber: String(result.awbNumber), cost: Number(result.awbCost ?? 0), dryRun: false }
}

/**
 * `POST /api/awb/estimate-cost` — cât ar costa AWB-ul, fără să-l emită. Nu are
 * efect la curier, deci merge și în simulare; validează aceleași câmpuri ca
 * emiterea (adresă, serviciu, tip de colet).
 */
export async function estimateCost(input: SamedayAwbInput): Promise<number> {
  const body = buildAwbForm(input)
  body.delete('clientInternalReference')
  body.delete('observation')
  const response = await requestJson<{ amount?: number | string; cost?: number | string }>('/api/awb/estimate-cost', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  return Number(response?.amount ?? response?.cost ?? 0)
}

/** `DELETE /api/awb/{awb}` — merge doar cât coletul n-a fost preluat de curier. */
export async function deleteAwb(awb: string, dryRun: boolean): Promise<void> {
  if (dryRun) return
  try {
    await requestJson(`/api/awb/${encodeURIComponent(awb)}`, { method: 'DELETE' })
  } catch (error) {
    // Deja anulat (alt tab, sau direct în eAWB): rezultatul dorit.
    if (error instanceof SamedayError && error.status === 404) return
    throw error
  }
}

/** Eticheta, ca PDF (`A6` = eticheta de colet, `A4` = pagina întreagă). */
export async function downloadLabel(awb: string, format: 'A4' | 'A6' = 'A6'): Promise<Uint8Array> {
  const response = await request(`/api/awb/download/${encodeURIComponent(awb)}/${format}`, { headers: { Accept: 'application/pdf' } })
  if (!response.ok) {
    const body = await readJson(response)
    throw new SamedayError(`Eticheta ${awb} nu a putut fi descărcată: ${describeError(body)}`, response.status, body)
  }
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Mesajul de eroare al curierului: `{"message": …}` sau, la validare,
 * `{"errors": {"children": {"awbRecipient": …}}}` — câmp cu câmp.
 */
export function describeError(body: unknown): string {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body ? body : 'fără detalii'
  const record = body as Record<string, unknown>
  const message = typeof record.message === 'string' ? record.message : ''
  if (message && !record.errors) return message

  const collected: string[] = []
  const walk = (node: unknown, path: string, depth: number) => {
    if (depth > 6 || collected.length >= 5) return
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === 'string') collected.push(path ? `${path}: ${item}` : item)
        else walk(item, path, depth + 1)
      }
      return
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        walk(value, key === 'children' || key === 'errors' ? path : path ? `${path}.${key}` : key, depth + 1)
      }
    }
  }
  walk(record.errors ?? record, '', 0)
  if (!collected.length) return message || JSON.stringify(body).slice(0, 300)
  return message ? `${message} — ${collected.join('; ')}` : collected.join('; ')
}
