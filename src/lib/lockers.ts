import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { listLockers, type SamedayLocker } from './sameday'

/**
 * Easybox-urile Sameday în baza noastră: sincronizarea de noapte și căutarea
 * pentru selectorul din pagina de comandă.
 *
 * Sincronizarea scrie în bloc, cu SQL (`INSERT … ON CONFLICT`): ~7.500 de
 * scrieri una câte una prin Payload ar depăși durata unei funcții Vercel. Un
 * punct care nu mai apare la Sameday devine inactiv, nu se șterge — comenzile
 * vechi îl referă.
 */

type LockerRow = SamedayLocker & { clientVisible?: boolean }

const CHUNK = 500

export async function syncLockers(payload: Payload) {
  const started = new Date()
  const all = (await listLockers()) as LockerRow[]
  // Doar dulapurile easybox: punctele „SAMEDAY point” (cu operator) merg pe alt
  // serviciu (PUDO, `oohLastMile`) și nu sunt în oferta de acum.
  const visible = all.filter(
    (locker) => locker.lockerId && /^easybox\b/i.test(locker.name?.trim() ?? '') && locker.clientVisible !== false,
  )
  // Un ID de două ori în aceeași scriere oprește tot INSERT-ul („cannot affect row a second time”).
  const lockers = [...new Map(visible.map((locker) => [Number(locker.lockerId), locker])).values()]

  const db = payload.db.drizzle
  // Un răspuns trunchiat ar dezactiva multe puncte: sub 90% din cele active acum, nu atingem nimic.
  const active = await db.execute(sql`SELECT count(*)::int AS "n" FROM "pickup_points" WHERE "active" = true`)
  const activeNow = Number((active.rows?.[0] as { n?: number } | undefined)?.n ?? 0)
  if (lockers.length < 1000 || lockers.length < activeNow * 0.9) {
    throw new Error(`Sameday a întors doar ${lockers.length} easybox-uri (active acum: ${activeNow}); sincronizarea s-a oprit.`)
  }

  for (let i = 0; i < lockers.length; i += CHUNK) {
    const rows = lockers.slice(i, i + CHUNK).map(
      (l) =>
        sql`(${l.lockerId}, ${l.name.trim()}, ${(l.address ?? '').trim()}, ${l.city ?? null}, ${l.county ?? null}, ${l.postalCode ?? null}, ${l.lat ?? null}, ${l.lng ?? null}, true, ${started.toISOString()}, now(), now())`,
    )
    // GREATEST: o sincronizare mai veche, încă în lucru, nu dă înapoi ora uneia mai noi (care ar dezactiva punctul).
    await db.execute(sql`
      INSERT INTO "pickup_points" ("external_id", "name", "address", "city", "county", "postal_code", "lat", "lng", "active", "last_seen_at", "updated_at", "created_at")
      VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT ("external_id") DO UPDATE SET
        "name" = EXCLUDED."name", "address" = EXCLUDED."address", "city" = EXCLUDED."city", "county" = EXCLUDED."county",
        "postal_code" = EXCLUDED."postal_code", "lat" = EXCLUDED."lat", "lng" = EXCLUDED."lng",
        "active" = true, "last_seen_at" = GREATEST("pickup_points"."last_seen_at", EXCLUDED."last_seen_at"), "updated_at" = now()
    `)
  }

  const deactivated = await db.execute(sql`
    UPDATE "pickup_points" SET "active" = false, "updated_at" = now()
    WHERE "active" = true AND ("last_seen_at" IS NULL OR "last_seen_at" < ${started.toISOString()})
  `)

  return { received: all.length, synced: lockers.length, duplicates: visible.length - lockers.length, deactivated: deactivated.rowCount ?? 0, ms: Date.now() - started.getTime() }
}

// ---------------------------------------------------------------------------
// Căutare
// ---------------------------------------------------------------------------

export type LockerResult = {
  id: number
  lockerId: number
  name: string
  address: string
  city: string | null
  county: string | null
  postalCode: string | null
  lat: number | null
  lng: number | null
}

export type LockerQuery =
  | { kind: 'text'; q: string; limit?: number }
  | { kind: 'bbox'; south: number; west: number; north: number; east: number; limit?: number }
  | { kind: 'near'; lat: number; lng: number; limit?: number }

/** Litere mici și fără diacritice, pentru o căutare care iartă „Timisoara” / „Timișoara”. */
export const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

// Aceeași lungime în ambele liste: `translate` potrivește literă cu literă.
const FOLD_FROM = 'ăâîșşțţáéíóöőúüű'
const FOLD_TO = 'aaissttaeiooouuu'
const FOLD_SQL = (column: string) => sql.raw(`translate(lower("${column}"), '${FOLD_FROM}', '${FOLD_TO}')`)
if ([...FOLD_FROM].length !== [...FOLD_TO].length) throw new Error('lockers: listele de diacritice au lungimi diferite')

export async function searchLockers(payload: Payload, query: LockerQuery): Promise<LockerResult[]> {
  return (await searchLockersPage(payload, query)).results
}

/** Căutarea, cu `truncated` când sunt mai multe puncte decât limita (harta le arată pe cele mai apropiate de centru). */
export async function searchLockersPage(payload: Payload, query: LockerQuery): Promise<{ results: LockerResult[]; truncated: boolean }> {
  const db = payload.db.drizzle
  const wanted = Math.min(Math.max(query.limit ?? 50, 1), 300)
  // Un rând în plus: dacă vine, rezultatele sunt trunchiate.
  const limit = wanted + 1
  const select = sql`SELECT "id", "external_id" AS "lockerId", "name", "address", "city", "county", "postal_code" AS "postalCode", "lat", "lng" FROM "pickup_points" WHERE "active" = true`

  let result
  if (query.kind === 'text') {
    // Fiecare cuvânt trebuie să apară în nume, adresă, localitate sau județ.
    const words = fold(query.q).split(/\s+/).filter((w) => w.length >= 2).slice(0, 5)
    if (!words.length) return { results: [], truncated: false }
    const haystack = sql`(${FOLD_SQL('name')} || ' ' || ${FOLD_SQL('address')} || ' ' || coalesce(${FOLD_SQL('city')}, '') || ' ' || coalesce(${FOLD_SQL('county')}, ''))`
    const conditions = words.map((w) => sql`${haystack} LIKE ${`%${w}%`}`)
    // Întâi punctele din localitatea căutată („brașov” → Brașov, apoi satele din județ), apoi alfabetic.
    const inCity = sql.join(words.map((w) => sql`coalesce(${FOLD_SQL('city')}, '') LIKE ${`%${w}%`}`), sql` OR `)
    result = await db.execute(sql`${select} AND ${sql.join(conditions, sql` AND `)} ORDER BY (${inCity}) DESC, "city", "name" LIMIT ${limit}`)
  } else if (query.kind === 'bbox') {
    // Cele mai apropiate de centrul hărții, nu o selecție la întâmplare când sunt prea multe.
    const lat = (query.south + query.north) / 2
    const lng = (query.west + query.east) / 2
    const cos = Math.cos((lat * Math.PI) / 180)
    result = await db.execute(
      sql`${select} AND "lat" BETWEEN ${query.south} AND ${query.north} AND "lng" BETWEEN ${query.west} AND ${query.east}
        ORDER BY (("lat" - ${lat}) ^ 2 + (("lng" - ${lng}) * ${cos}) ^ 2) LIMIT ${limit}`,
    )
  } else {
    // Cele mai apropiate: distanță aproximativă (suficientă la scara unui oraș).
    const cos = Math.cos((query.lat * Math.PI) / 180)
    result = await db.execute(
      sql`${select} AND "lat" IS NOT NULL ORDER BY (("lat" - ${query.lat}) ^ 2 + (("lng" - ${query.lng}) * ${cos}) ^ 2) LIMIT ${limit}`,
    )
  }

  const rows = result.rows as Array<Record<string, unknown>>
  const truncated = rows.length > wanted
  const results = rows.slice(0, wanted).map((row) => ({
    id: Number(row.id),
    lockerId: Number(row.lockerId),
    name: String(row.name),
    address: String(row.address),
    city: (row.city as string) ?? null,
    county: (row.county as string) ?? null,
    postalCode: (row.postalCode as string) ?? null,
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
  }))
  return { results, truncated }
}

export async function lockerById(payload: Payload, lockerId: number): Promise<LockerResult | null> {
  const result = await payload.db.drizzle.execute(
    sql`SELECT "id", "external_id" AS "lockerId", "name", "address", "city", "county", "postal_code" AS "postalCode", "lat", "lng" FROM "pickup_points" WHERE "external_id" = ${lockerId} AND "active" = true LIMIT 1`,
  )
  const row = (result.rows as Array<Record<string, unknown>>)[0]
  if (!row) return null
  return {
    id: Number(row.id),
    lockerId: Number(row.lockerId),
    name: String(row.name),
    address: String(row.address),
    city: (row.city as string) ?? null,
    county: (row.county as string) ?? null,
    postalCode: (row.postalCode as string) ?? null,
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
  }
}
