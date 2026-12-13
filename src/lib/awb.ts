import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { lockerById } from './lockers'
import { notifyAdmin, orderAdminPath } from './notify'
import type { Shipment } from '@/payload-types'
import { findCounty } from './ro-counties'
import { createAwb, deleteAwb, downloadLabel, resolveCity, SamedayError, samedaySettings } from './sameday'
import type { SamedayAwbInput } from './sameday-awb'

/**
 * AWB-ul Sameday al unei expediții (un plic dintr-o lună): emitere, anulare,
 * etichetă. Se cheamă doar din admin, manual (D-10).
 *
 * Garda împotriva dublei emiteri (`POST /api/awb` nu e idempotent la curier):
 * expediția se „rezervă” atomic în baza de date — `awb_issued_at` primește ora
 * încercării doar dacă nu are AWB și nicio altă încercare nu a început. Un
 * dublu-click sau două taburi primesc „emitere în curs”, nu un al doilea colet.
 *
 * Rezervarea se eliberează doar când e sigur că nu s-a emis nimic (date
 * greșite, Sameday a refuzat cererea). Dacă cererea poate să fi ajuns la curier
 * (timeout, eroare 5xx, funcție oprită la jumătate), plicul rămâne blocat până
 * când cineva verifică în eAWB și alege: „nu există” (`resetStuckAwb`) sau
 * „există, cu numărul …” (`recordExistingAwb`). Fără asta, un nou click ar
 * putea emite al doilea colet pentru același plic.
 */

export type AwbOutcome =
  | { ok: true; shipmentId: number; awb: string; dryRun: boolean; cost: number }
  | { ok: false; shipmentId: number; error: string; suggestions?: string[]; uncertain?: boolean }

async function loadShipment(payload: Payload, id: number) {
  return payload.findByID({ collection: 'shipments', id, depth: 0, overrideAccess: true }) as Promise<Shipment>
}

async function claim(payload: Payload, id: number): Promise<boolean> {
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "shipments" SET "awb_issued_at" = now(), "updated_at" = now()
    WHERE "id" = ${id} AND "awb" IS NULL AND "awb_issued_at" IS NULL AND "status" = 'pending' AND "carrier" = 'sameday'
    RETURNING "id"
  `)
  return (result.rows?.length ?? 0) === 1
}

const rows = (result: { rows?: unknown[] }) => result.rows?.length ?? 0

async function release(payload: Payload, id: number, error: string) {
  await payload.db.drizzle.execute(sql`
    UPDATE "shipments" SET "awb_issued_at" = NULL, "awb_error" = ${error.slice(0, 1000)}, "updated_at" = now()
    WHERE "id" = ${id} AND "awb" IS NULL
  `)
}

/** Plicul rămâne blocat: nu știm dacă AWB-ul există la Sameday. */
async function markUncertain(payload: Payload, id: number, error: string) {
  const text = `Rezultat nesigur: ${error} Verifică în eAWB Sameday dacă există un AWB pentru acest plic, apoi alege „Nu există” sau „Există”.`
  await payload.db.drizzle.execute(sql`
    UPDATE "shipments" SET "awb_error" = ${text.slice(0, 1000)}, "updated_at" = now()
    WHERE "id" = ${id} AND "awb" IS NULL
  `)
  return text
}

/** Plicul e blocat de o emitere cu rezultat necunoscut (sau încă în curs). */
export const awbBlocked = (s: Pick<Shipment, 'awb' | 'awbIssuedAt'>) => !s.awb && Boolean(s.awbIssuedAt)

/** Datele cererii, din expediție (și din easybox-ul ales, la livrarea în locker). */
async function buildInput(payload: Payload, s: Shipment): Promise<{ input: SamedayAwbInput } | { error: string; suggestions?: string[] }> {
  const settings = samedaySettings()
  const easybox = s.deliveryType === 'easybox'

  let countyText = s.county
  let cityText = s.city
  let postalCode = s.postalCode
  let address = s.address
  if (easybox) {
    if (!s.lockerId) return { error: 'expediția nu are easybox ales' }
    const locker = await lockerById(payload, Number(s.lockerId))
    if (!locker) return { error: `easybox-ul ${s.lockerId} nu mai este activ la Sameday; alege altul pe comandă` }
    countyText = locker.county
    cityText = locker.city
    postalCode = locker.postalCode
    address = locker.address
  }

  const county = findCounty(countyText)
  if (!county) return { error: `județul „${countyText ?? ''}” nu e recunoscut; corectează-l pe comandă` }
  const city = await resolveCity(county.samedayId, cityText ?? '', postalCode)
  if (!city.ok) return { error: city.reason, suggestions: city.suggestions }

  // Referința din eAWB: numărul comenzii (cum îl știe clientul) și plicul.
  const orderId = typeof s.order === 'object' ? s.order.id : s.order
  const order = await payload.findByID({ collection: 'orders', id: orderId, depth: 0, overrideAccess: true, disableErrors: true, select: { reference: true } })
  const reference = (order as { reference?: string } | null)?.reference ?? s.key

  return {
    input: {
      pickupPointId: settings.pickupPointId,
      serviceId: easybox ? settings.serviceLocker : settings.serviceHome,
      packageType: settings.packageType,
      weightKg: settings.weightKg,
      lockerId: easybox ? Number(s.lockerId) : null,
      reference: `${reference} / plic ${s.sequence} / ${s.edition}`,
      recipient: {
        name: s.recipientName ?? '',
        phone: s.recipientPhone ?? '',
        email: s.recipientEmail,
        address: address ?? '',
        cityId: city.cityId,
        countyId: county.samedayId,
        postalCode,
      },
    },
  }
}

/** Salvează AWB-ul emis. Încearcă de două ori: un AWB emis și nesalvat ar fi un colet „pierdut”. */
async function saveIssuedAwb(payload: Payload, id: number, awb: string, dryRun: boolean): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await payload.db.drizzle.execute(sql`
        UPDATE "shipments"
        SET "awb" = ${awb}, "awb_issued_at" = now(), "dry_run" = ${dryRun}, "awb_error" = NULL, "status" = 'awb-issued', "updated_at" = now()
        WHERE "id" = ${id} AND "awb" IS NULL
        RETURNING "id"
      `)
      return rows(result) === 1
    } catch (error) {
      payload.logger.error({ err: error }, `[posta-lunii] AWB ${awb} (expediția ${id}) nu a putut fi salvat, încercarea ${attempt}`)
    }
  }
  return false
}

export async function issueShipmentAwb(payload: Payload, id: number): Promise<AwbOutcome> {
  const shipment = await loadShipment(payload, id)
  if (shipment.carrier !== 'sameday') return { ok: false, shipmentId: id, error: 'expediția nu e cu Sameday' }
  if (shipment.awb) return { ok: false, shipmentId: id, error: `are deja AWB-ul ${shipment.awb}` }
  if (shipment.status !== 'pending') return { ok: false, shipmentId: id, error: `starea „${shipment.status}” nu permite emiterea` }

  if (!(await claim(payload, id))) {
    return awbBlocked(await loadShipment(payload, id))
      ? { ok: false, shipmentId: id, uncertain: true, error: 'emiterea e în curs sau are rezultat nesigur; verifică în eAWB Sameday' }
      : { ok: false, shipmentId: id, error: 'expediția s-a schimbat între timp; reîncarcă pagina' }
  }

  let issued: Awaited<ReturnType<typeof createAwb>>
  try {
    const built = await buildInput(payload, shipment)
    if ('error' in built) {
      await release(payload, id, built.error)
      return { ok: false, shipmentId: id, error: built.error, suggestions: built.suggestions }
    }
    issued = await createAwb(built.input)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof SamedayError && error.uncertain) {
      const text = await markUncertain(payload, id, message)
      return { ok: false, shipmentId: id, uncertain: true, error: text }
    }
    await release(payload, id, message)
    return { ok: false, shipmentId: id, error: message }
  }

  if (!(await saveIssuedAwb(payload, id, issued.awbNumber, issued.dryRun))) {
    // AWB-ul există la Sameday, dar nu e pe plic: plicul rămâne blocat, adminul află numărul.
    const text = `AWB-ul ${issued.awbNumber} a fost emis la Sameday, dar nu a putut fi salvat pe plic. Introdu-l cu „Există”, sau anulează-l în eAWB.`
    await markUncertain(payload, id, text).catch(() => undefined)
    const orderId = typeof shipment.order === 'object' ? shipment.order.id : shipment.order
    await notifyAdmin(payload, {
      title: 'AWB emis, nesalvat',
      intro: text,
      rows: [
        ['Plicul', shipment.key],
        ['AWB', issued.awbNumber],
      ],
      adminPath: orderAdminPath(orderId),
    })
    return { ok: false, shipmentId: id, uncertain: true, error: text }
  }
  return { ok: true, shipmentId: id, awb: issued.awbNumber, dryRun: issued.dryRun, cost: issued.cost }
}

/** Anulează AWB-ul la curier (merge doar înainte de preluare) și readuce expediția la „de trimis”. */
export async function cancelShipmentAwb(payload: Payload, id: number): Promise<AwbOutcome> {
  const shipment = await loadShipment(payload, id)
  if (!shipment.awb) return { ok: false, shipmentId: id, error: 'expediția nu are AWB' }
  if (shipment.status !== 'awb-issued') return { ok: false, shipmentId: id, error: `starea „${shipment.status}” nu permite anularea` }
  try {
    await deleteAwb(shipment.awb, Boolean(shipment.dryRun))
  } catch (error) {
    return { ok: false, shipmentId: id, error: error instanceof Error ? error.message : String(error) }
  }
  const note = `AWB ${shipment.awb}${shipment.dryRun ? ' (simulat)' : ''} anulat la ${new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' })}`
  // Doar dacă AWB-ul e încă același (alt tab poate să-l fi anulat și reemis între timp).
  await payload.db.drizzle.execute(sql`
    UPDATE "shipments"
    SET "awb" = NULL, "awb_issued_at" = NULL, "dry_run" = NULL, "awb_error" = NULL, "status" = 'pending',
        "notes" = concat_ws(E'\\n', NULLIF("notes", ''), ${note}::text), "updated_at" = now()
    WHERE "id" = ${id} AND "awb" = ${shipment.awb}
  `)
  return { ok: true, shipmentId: id, awb: shipment.awb, dryRun: Boolean(shipment.dryRun), cost: 0 }
}

/** „Nu există la Sameday”: deblochează un plic cu emitere nesigură, ca AWB-ul să poată fi emis din nou. */
export async function resetStuckAwb(payload: Payload, id: number, who: string): Promise<AwbOutcome> {
  const note = `Emitere nesigură verificată de ${who}: AWB-ul nu există la Sameday; plic deblocat la ${new Date().toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' })}`
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "shipments"
    SET "awb_issued_at" = NULL, "awb_error" = NULL, "notes" = concat_ws(E'\\n', NULLIF("notes", ''), ${note}::text), "updated_at" = now()
    WHERE "id" = ${id} AND "awb" IS NULL AND "awb_issued_at" IS NOT NULL AND "awb_issued_at" < now() - interval '2 minutes'
    RETURNING "id"
  `)
  if (rows(result) !== 1) return { ok: false, shipmentId: id, error: 'plicul nu e blocat (sau emiterea a pornit acum mai puțin de 2 minute)' }
  return { ok: true, shipmentId: id, awb: '', dryRun: false, cost: 0 }
}

const AWB_RE = /^[A-Z0-9]{8,30}$/

/** „Există la Sameday”: trece pe plic AWB-ul găsit în eAWB, după ce verifică la Sameday că există (eticheta). */
export async function recordExistingAwb(payload: Payload, id: number, rawAwb: string): Promise<AwbOutcome> {
  const awb = rawAwb.trim().toUpperCase()
  if (!AWB_RE.test(awb)) return { ok: false, shipmentId: id, error: 'numărul de AWB nu pare corect (doar litere și cifre)' }
  const shipment = await loadShipment(payload, id)
  if (shipment.carrier !== 'sameday') return { ok: false, shipmentId: id, error: 'expediția nu e cu Sameday' }
  if (shipment.awb) return { ok: false, shipmentId: id, error: `are deja AWB-ul ${shipment.awb}` }
  try {
    await downloadLabel(awb, 'A6')
  } catch (error) {
    return { ok: false, shipmentId: id, error: `AWB-ul ${awb} nu a putut fi verificat la Sameday: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!(await saveIssuedAwb(payload, id, awb, false))) return { ok: false, shipmentId: id, error: 'plicul are deja un AWB; reîncarcă pagina' }
  return { ok: true, shipmentId: id, awb, dryRun: false, cost: 0 }
}

export async function shipmentLabel(payload: Payload, id: number): Promise<{ pdf: Uint8Array; awb: string } | { error: string }> {
  const shipment = await loadShipment(payload, id)
  if (!shipment.awb) return { error: 'expediția nu are AWB' }
  if (shipment.dryRun) return { error: `AWB-ul ${shipment.awb} e simulat (SAMEDAY_DRY_RUN=1) și nu are etichetă` }
  return { pdf: await downloadLabel(shipment.awb, 'A6'), awb: shipment.awb }
}
