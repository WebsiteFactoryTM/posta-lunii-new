import { getPayload } from 'payload'
import config from '@payload-config'

import { searchLockersPage, type LockerQuery } from '@/lib/lockers'

/**
 * Căutarea easybox-urilor pentru selectorul din pagina de comandă. Publică
 * (datele sunt publice și la Sameday), cu cache scurt pe CDN.
 *
 * - `?q=timisoara aradului` — după text (nume, adresă, localitate, județ);
 * - `?bbox=sud,vest,nord,est` — punctele din cadrul hărții;
 * - `?lat=…&lng=…` — cele mai apropiate.
 */
const num = (value: string | null) => (value === null || value === '' ? NaN : Number(value))

function parse(params: URLSearchParams): LockerQuery | null {
  const limit = Number(params.get('limit')) || undefined
  const q = params.get('q')?.trim()
  if (q) return q.length > 80 ? null : { kind: 'text', q, limit }

  const bbox = params.get('bbox')?.split(',').map(Number)
  if (bbox?.length === 4 && bbox.every(Number.isFinite)) {
    const [south, west, north, east] = bbox
    // Un cadru prea mare (toată țara) ar întoarce mii de puncte: cerem apropierea hărții.
    if (north - south > 3 || east - west > 5) return null
    return { kind: 'bbox', south, west, north, east, limit: limit ?? 300 }
  }

  const lat = num(params.get('lat'))
  const lng = num(params.get('lng'))
  if (Number.isFinite(lat) && Number.isFinite(lng)) return { kind: 'near', lat, lng, limit: limit ?? 20 }
  return null
}

export async function GET(request: Request) {
  const query = parse(new URL(request.url).searchParams)
  if (!query) return Response.json({ results: [], tooWide: true })
  const payload = await getPayload({ config })
  const { results, truncated } = await searchLockersPage(payload, query)
  return Response.json(
    { results, truncated },
    { headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400' } },
  )
}
