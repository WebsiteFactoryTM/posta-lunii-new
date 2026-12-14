import { PDFDocument, StandardFonts } from 'pdf-lib'
import { sql } from '@payloadcms/db-postgres'
import type { Payload, PayloadRequest, Where } from 'payload'

import type { Shipment } from '@/payload-types'

import { isStaff } from './access'
import { awbBlocked, cancelShipmentAwb, issueShipmentAwb, recordExistingAwb, resetStuckAwb, shipmentLabel } from './awb'
import { countryName } from './countries'
import { refreshCustomerTypesSafely } from './customer-type'
import { addMonths, isEdition, type Edition } from './editions'
import { downloadLabel, samedayDryRun } from './sameday'

/**
 * Rutele adminului pentru expediții (D-06): AWB-ul se emite doar de aici, la
 * cererea unui utilizator autentificat în `/admin`. Lotul îl face interfața,
 * un AWB după altul, ca fiecare rând să-și arate rezultatul (și ca o cerere să
 * nu depășească durata maximă a unei funcții).
 */

const json = (body: unknown, status = 200) => Response.json(body, { status })

function routeId(req: PayloadRequest): number | null {
  const id = Number(req.routeParams?.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** Ediția pregătită acum: plicurile lunii următoare pleacă la sfârșitul lunii curente. */
export function dispatchEdition(now: Date = new Date()): Edition {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit' }).formatToParts(now)
  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  return addMonths(`${year}-${month}` as Edition, 1)
}

const editionParam = (req: PayloadRequest): Edition => {
  const value = req.searchParams?.get('editie')
  return isEdition(value) ? value : dispatchEdition()
}

// ---------------------------------------------------------------------------
// Expedițiile unei ediții
// ---------------------------------------------------------------------------

export type EditionRow = Pick<Shipment, 'id' | 'key' | 'sequence' | 'carrier' | 'deliveryType' | 'status' | 'awb' | 'dryRun' | 'awbError' | 'recipientName' | 'city' | 'lockerName'> & {
  order: number
  /** Numărul comenzii (PL-…), ca în emailuri și în Stripe. */
  reference: string
  /** Emitere cu rezultat nesigur (sau în curs): se verifică în eAWB înainte de orice. */
  blocked: boolean
}

export type EditionSummary = {
  edition: Edition
  dryRun: boolean
  counts: {
    postaRomana: number
    /** Poșta Română încă „De expediat” (se marchează „Expediat” după predarea la poștă). */
    postaRomanaPending: number
    international: number
    samedayPending: number
    samedayIssued: number
    /** Dintre cele cu AWB: câte sunt reale (au etichetă) și câte simulate. */
    samedayReal: number
    samedaySimulated: number
    samedayBlocked: number
    canceled: number
  }
  /** Plicuri Sameday `De expediat` din edițiile anterioare (o plată venită târziu, un AWB uitat). */
  overdue: number
  /** Poșta Română `De expediat` din edițiile anterioare (nemarcate „Expediat”). */
  overduePostaRomana: number
  /** Câte etichete intră într-un PDF (vezi `LABELS_PER_FILE`). */
  labelsPerFile: number
  /** Ediția are mai multe plicuri decât se citesc odată: cifrele sunt parțiale. */
  truncated: boolean
  sameday: EditionRow[]
}

const orderId = (s: Shipment) => (typeof s.order === 'object' ? s.order.id : s.order)

async function orderReferences(payload: Payload, shipments: Shipment[]): Promise<Map<number, string>> {
  const ids = [...new Set(shipments.map(orderId))]
  if (!ids.length) return new Map()
  const orders = await payload.find({ collection: 'orders', where: { id: { in: ids } }, limit: ids.length, depth: 0, overrideAccess: true, select: { reference: true } })
  return new Map(orders.docs.map((o) => [o.id, (o as { reference?: string }).reference ?? String(o.id)]))
}

const toRow = (s: Shipment, reference: string): EditionRow => ({
  id: s.id,
  reference,
  key: s.key,
  order: orderId(s),
  sequence: s.sequence,
  carrier: s.carrier,
  deliveryType: s.deliveryType,
  status: s.status,
  awb: s.awb,
  dryRun: s.dryRun,
  awbError: s.awbError,
  recipientName: s.recipientName,
  city: s.city,
  lockerName: s.lockerName,
  blocked: awbBlocked(s),
})

/** Cât se citește odată dintr-o ediție. Peste: sumarul o spune (`truncated`). */
const EDITION_LIMIT = 2000

async function editionShipments(payload: Payload, edition: Edition, where: Where[] = []) {
  const result = await payload.find({
    collection: 'shipments',
    where: { and: [{ edition: { equals: edition } }, ...where] },
    sort: 'id',
    limit: EDITION_LIMIT,
    depth: 0,
    overrideAccess: true,
  })
  return { docs: result.docs as Shipment[], truncated: result.totalDocs > result.docs.length }
}

export async function editionSummary(payload: Payload, edition: Edition): Promise<EditionSummary> {
  const { docs: all, truncated } = await editionShipments(payload, edition)
  const live = all.filter((s) => s.status !== 'canceled')
  const sameday = live.filter((s) => s.carrier === 'sameday')
  const withAwb = sameday.filter((s) => s.awb)
  const references = await orderReferences(payload, sameday)
  const overdueWhere = (carrier: string): Where => ({ and: [{ edition: { less_than: edition } }, { status: { equals: 'pending' } }, { carrier: { equals: carrier } }] })
  const [overdue, overduePostaRomana] = await Promise.all([
    payload.count({ collection: 'shipments', where: overdueWhere('sameday'), overrideAccess: true }),
    payload.count({ collection: 'shipments', where: overdueWhere('posta-romana'), overrideAccess: true }),
  ])
  return {
    edition,
    dryRun: samedayDryRun(),
    counts: {
      postaRomana: live.filter((s) => s.carrier === 'posta-romana' && s.deliveryType !== 'international').length,
      postaRomanaPending: live.filter((s) => s.carrier === 'posta-romana' && s.status === 'pending').length,
      international: live.filter((s) => s.deliveryType === 'international').length,
      samedayPending: sameday.filter((s) => s.status === 'pending').length,
      samedayIssued: sameday.filter((s) => s.status !== 'pending').length,
      samedayReal: withAwb.filter((s) => !s.dryRun).length,
      samedaySimulated: withAwb.filter((s) => s.dryRun).length,
      samedayBlocked: sameday.filter(awbBlocked).length,
      canceled: all.length - live.length,
    },
    overdue: overdue.totalDocs,
    overduePostaRomana: overduePostaRomana.totalDocs,
    labelsPerFile: LABELS_PER_FILE,
    truncated,
    sameday: sameday.map((s) => toRow(s, references.get(orderId(s)) ?? String(orderId(s)))),
  }
}

// ---------------------------------------------------------------------------
// Etichete: un singur PDF pentru imprimantă
// ---------------------------------------------------------------------------

/**
 * Câte etichete într-un PDF: o etichetă A6 reală are ~130 KB, iar un răspuns
 * Vercel are cel mult ~4,5 MB. 25 de etichete ≈ 3,3 MB, cu rezervă.
 */
export const LABELS_PER_FILE = 25

/** Toate paginile PDF-urilor date, în ordine, într-un singur document. */
export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  const merged = await PDFDocument.create()
  for (const file of files) {
    const source = await PDFDocument.load(file)
    const pages = await merged.copyPages(source, source.getPageIndices())
    pages.forEach((page) => merged.addPage(page))
  }
  return merged.save()
}

/** O pagină A6 în locul unei etichete care n-a putut fi descărcată (fără diacritice: fontul standard nu le are). */
async function missingLabelPage(awb: string, reason: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([298, 420])
  const ascii = (text: string) => text.normalize('NFD').replace(/[^\x20-\x7E]/g, '')
  page.drawText('ETICHETA LIPSA', { x: 24, y: 370, size: 18, font })
  page.drawText(`AWB ${ascii(awb)}`, { x: 24, y: 340, size: 12, font })
  ascii(reason)
    .match(/.{1,44}(\s|$)/g)
    ?.slice(0, 12)
    .forEach((line, i) => page.drawText(line.trim(), { x: 24, y: 310 - i * 14, size: 9, font }))
  page.drawText('Descarca eticheta din Fisa comenzii.', { x: 24, y: 60, size: 9, font })
  return doc.save()
}

async function mergedLabels(awbs: string[]): Promise<{ pdf: Uint8Array; missing: string[] }> {
  const files: Uint8Array[] = []
  const missing: string[] = []
  // Câte 4 descărcări odată: destul de repede, fără să sufocăm API-ul Sameday.
  for (let i = 0; i < awbs.length; i += 4) {
    const batch = awbs.slice(i, i + 4)
    const results = await Promise.allSettled(batch.map((awb) => downloadLabel(awb, 'A6')))
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        files.push(result.value)
      } else {
        // O etichetă lipsă nu strică tot fișierul: în locul ei, o pagină care spune care lipsește.
        missing.push(batch[index])
        files.push(await missingLabelPage(batch[index], result.reason instanceof Error ? result.reason.message : String(result.reason)))
      }
    }
  }
  return { pdf: await mergePdfs(files), missing }
}

const pdfResponse = (pdf: Uint8Array, filename: string) =>
  new Response(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })

// ---------------------------------------------------------------------------
// Poșta Română: adresele ediției, pentru borderou sau etichete
// ---------------------------------------------------------------------------

const CSV_COLUMNS = ['Nr', 'Nume', 'Adresa', 'Localitate', 'Judet', 'Cod postal', 'Tara', 'Telefon', 'Comanda', 'Plic', 'Editia'] as const

/** O celulă păstrată ca text în Excel (zerourile din față la telefon și cod poștal). */
export type CsvCell = string | { text: string }

/** Doar caractere sigure pentru `="…"`: cifre, litere, spațiu, `+`, `-`. */
export const csvText = (value: string | null | undefined): CsvCell => ({ text: (value ?? '').replace(/[^0-9A-Za-z +-]/g, '') })

/**
 * `;` și BOM: așa îl deschide corect Excel în română, cu diacritice. O valoare
 * care începe cu `=`, `+`, `-`, `@` (formulă în Excel) primește un `'` în față:
 * numele și adresele vin de la clienți.
 */
export function toCsv(rows: CsvCell[][]): string {
  const quote = (value: string) => (/[;"\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
  const cell = (value: CsvCell) => {
    if (typeof value !== 'string') return value.text ? quote(`="${value.text}"`) : ''
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
    return quote(safe)
  }
  return '﻿' + rows.map((row) => row.map((value) => cell(value ?? '')).join(';')).join('\r\n') + '\r\n'
}

export async function postaRomanaCsv(payload: Payload, edition: Edition): Promise<{ csv: string; count: number; truncated: boolean }> {
  const { docs: shipments, truncated } = await editionShipments(payload, edition, [{ carrier: { equals: 'posta-romana' } }, { status: { not_equals: 'canceled' } }])
  const reference = await orderReferences(payload, shipments)
  // Întâi România, pe județe și localități; apoi străinătatea, pe țări.
  const sorted = [...shipments].sort((a, b) =>
    [a.country === 'RO' ? 0 : 1, a.country ?? '', a.county ?? '', a.city ?? '', a.recipientName ?? ''].join('|').localeCompare(
      [b.country === 'RO' ? 0 : 1, b.country ?? '', b.county ?? '', b.city ?? '', b.recipientName ?? ''].join('|'),
      'ro',
    ),
  )
  const rows: CsvCell[][] = sorted.map((s, index) => [
    String(index + 1),
    s.recipientName ?? '',
    (s.address ?? '').replace(/\s*\n\s*/g, ', '),
    s.city ?? '',
    s.county ?? '',
    csvText(s.postalCode),
    countryName(s.country ?? 'RO'),
    csvText(s.recipientPhone),
    reference.get(orderId(s)) ?? '',
    String(s.sequence),
    s.edition,
  ])
  return { csv: toCsv([[...CSV_COLUMNS], ...rows]), count: rows.length, truncated }
}

// ---------------------------------------------------------------------------
// Rutele (montate pe colecția `shipments`, deci sub /api/shipments)
// ---------------------------------------------------------------------------

type Handler = (req: PayloadRequest) => Promise<Response>

const staffOnly =
  (handler: Handler): Handler =>
  async (req) => (isStaff(req) ? handler(req) : json({ error: 'Doar din contul de administrare.' }, 403))

const awbAction = (action: (req: PayloadRequest, id: number) => Promise<Awaited<ReturnType<typeof issueShipmentAwb>>>): Handler =>
  staffOnly(async (req) => {
    const id = routeId(req)
    if (!id) return json({ error: 'Expediție inexistentă.' }, 400)
    try {
      const outcome = await action(req, id)
      // Un AWB emis pe ultimul plic al unui abonament integral îl încheie (sau, anulat, îl redeschide).
      if (outcome.ok) await refreshCustomerTypesSafely(req.payload, { shipmentIds: [id] })
      return json(outcome, outcome.ok ? 200 : 422)
    } catch (error) {
      req.payload.logger.error({ err: error }, `[posta-lunii] AWB, expediția ${id}`)
      return json({ ok: false, error: error instanceof Error ? error.message : 'Eroare neașteptată.' }, 500)
    }
  })

export const shipmentEndpoints = [
  {
    /** `GET /api/shipments/editie?editie=AAAA-LL` — sumarul ediției și rândurile Sameday. */
    path: '/editie',
    method: 'get' as const,
    handler: staffOnly(async (req) => json(await editionSummary(req.payload, editionParam(req)))),
  },
  {
    /** `GET /api/shipments/etichete?editie=AAAA-LL` (sau `?ids=1,2`) — etichetele A6 într-un singur PDF. */
    path: '/etichete',
    method: 'get' as const,
    handler: staffOnly(async (req) => {
      const ids = (req.searchParams?.get('ids') ?? '')
        .split(',')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)
      if (ids.length > LABELS_PER_FILE) return json({ error: `Cel mult ${LABELS_PER_FILE} etichete într-un fișier.` }, 413)
      const edition = editionParam(req)
      const page = Math.max(1, Math.floor(Number(req.searchParams?.get('pagina') ?? 1)) || 1)
      // Doar AWB-urile reale (cele simulate nu au etichetă), filtrate în baza de date.
      const real: Where[] = [{ awb: { exists: true } }, { dryRun: { equals: false } }, { status: { not_equals: 'canceled' } }]
      const where: Where = ids.length
        ? { and: [{ id: { in: ids } }, ...real] }
        : { and: [{ edition: { equals: edition } }, { carrier: { equals: 'sameday' } }, ...real] }
      const found = await req.payload.find({ collection: 'shipments', where, sort: 'id', limit: LABELS_PER_FILE, page: ids.length ? 1 : page, depth: 0, overrideAccess: true })
      const awbs = (found.docs as Shipment[]).map((s) => s.awb as string)
      if (!awbs.length) return json({ error: 'Nicio etichetă de descărcat: nu există AWB-uri reale emise (cele simulate nu au etichetă).' }, 404)
      try {
        const { pdf, missing } = await mergedLabels(awbs)
        if (missing.length) req.payload.logger.warn(`[posta-lunii] etichete lipsă în PDF: ${missing.join(', ')}`)
        const suffix = ids.length ? 'selectie' : found.totalPages > 1 ? `${edition}-${page}-din-${found.totalPages}` : edition
        return pdfResponse(pdf, `etichete-${suffix}.pdf`)
      } catch (error) {
        req.payload.logger.error({ err: error }, '[posta-lunii] etichetele Sameday nu au putut fi descărcate')
        return json({ error: error instanceof Error ? error.message : 'Etichetele nu au putut fi descărcate.' }, 502)
      }
    }),
  },
  {
    /** `GET /api/shipments/posta-romana.csv?editie=AAAA-LL` — adresele Poșta Română ale ediției. */
    path: '/posta-romana.csv',
    method: 'get' as const,
    handler: staffOnly(async (req) => {
      const edition = editionParam(req)
      const { csv, truncated } = await postaRomanaCsv(req.payload, edition)
      if (truncated) return json({ error: `Ediția are peste ${EDITION_LIMIT} plicuri Poșta Română; exportul ar fi incomplet.` }, 413)
      return new Response(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="posta-romana-${edition}.csv"`,
          'Cache-Control': 'private, no-store',
        },
      })
    }),
  },
  {
    /** `POST /api/shipments/posta-romana-expediat?editie=AAAA-LL` — plicurile Poșta Română ale ediției, „Expediat”. */
    path: '/posta-romana-expediat',
    method: 'post' as const,
    handler: staffOnly(async (req) => {
      const edition = editionParam(req)
      const result = await req.payload.update({
        collection: 'shipments',
        where: { and: [{ edition: { equals: edition } }, { carrier: { equals: 'posta-romana' } }, { status: { equals: 'pending' } }] },
        data: { status: 'sent' },
        overrideAccess: true,
        depth: 0,
        req,
      })
      // Ultimul plic al unui abonament integral a plecat: clientul devine „Neabonat”.
      if (result.docs.length) await refreshCustomerTypesSafely(req.payload, { orderIds: result.docs.map((s) => (typeof s.order === 'object' ? s.order.id : s.order)) })
      return json({ ok: true, updated: result.docs.length, errors: result.errors.length })
    }),
  },
  {
    /**
     * `POST /api/shipments/simulate-reset?editie=AAAA-LL` — readuce la „De expediat” plicurile
     * cu AWB simulat (SAMEDAY_DRY_RUN=1), ca să poată primi AWB-uri reale.
     */
    path: '/simulate-reset',
    method: 'post' as const,
    handler: staffOnly(async (req) => {
      const edition = editionParam(req)
      const reset = await req.payload.db.drizzle.execute(sql`
        UPDATE "shipments"
        SET "awb" = NULL, "awb_issued_at" = NULL, "dry_run" = NULL, "awb_error" = NULL, "status" = 'pending', "updated_at" = now()
        WHERE "edition" = ${edition} AND "carrier" = 'sameday' AND "dry_run" = true AND "status" = 'awb-issued'
        RETURNING "id"
      `)
      return json({ ok: true, reset: reset.rows?.length ?? 0 })
    }),
  },
  {
    /** `POST /api/shipments/:id/awb` — emite AWB-ul Sameday al unui plic. */
    path: '/:id/awb',
    method: 'post' as const,
    handler: awbAction((req, id) => issueShipmentAwb(req.payload, id)),
  },
  {
    /** `POST /api/shipments/:id/awb-anulare` — anulează AWB-ul (plicul revine la „De expediat"). */
    path: '/:id/awb-anulare',
    method: 'post' as const,
    handler: awbAction((req, id) => cancelShipmentAwb(req.payload, id)),
  },
  {
    /** `POST /api/shipments/:id/awb-deblocare` — emitere nesigură: AWB-ul NU există la Sameday, plicul se deblochează. */
    path: '/:id/awb-deblocare',
    method: 'post' as const,
    handler: awbAction((req, id) => resetStuckAwb(req.payload, id, req.user?.email ?? 'admin')),
  },
  {
    /** `POST /api/shipments/:id/awb-existent` `{ awb }` — emitere nesigură: AWB-ul există la Sameday, se trece pe plic. */
    path: '/:id/awb-existent',
    method: 'post' as const,
    handler: awbAction(async (req, id) => {
      const body = (await req.json?.().catch(() => null)) as { awb?: unknown } | null
      return recordExistingAwb(req.payload, id, typeof body?.awb === 'string' ? body.awb : '')
    }),
  },
  {
    /** `GET /api/shipments/:id/eticheta` — eticheta A6 a unui AWB. */
    path: '/:id/eticheta',
    method: 'get' as const,
    handler: staffOnly(async (req) => {
      const id = routeId(req)
      if (!id) return json({ error: 'Expediție inexistentă.' }, 400)
      try {
        const label = await shipmentLabel(req.payload, id)
        if ('error' in label) return json({ error: label.error }, 404)
        return pdfResponse(label.pdf, `awb-${label.awb}.pdf`)
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'Eticheta nu a putut fi descărcată.' }, 502)
      }
    }),
  },
]
