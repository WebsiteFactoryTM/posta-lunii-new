import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

/**
 * Tipul clientului, din comenzile lui plătite. Se folosește în lista de clienți
 * din admin (coloană și filtru) și în filtrele newsletterului.
 *
 * - **Abonat**: are un abonament de 12 luni în curs (cu plată lunară sau
 *   integrală): abonamentul merge încă la Stripe sau mai are plicuri de trimis.
 * - **Neabonat**: a cumpărat plicuri, dar nu are niciun abonament în curs (a
 *   luat un singur plic, sau abonamentul s-a încheiat ori a fost anulat).
 * - **Client**: a cumpărat doar altceva decât plicuri (magazinul, când va exista).
 * - **Fără comandă plătită**: de exemplu o comandă începută și neplătită.
 *
 * Definiția e una singură, în SQL, aici: câmpul salvat pe client
 * (`refreshCustomerTypes`) și filtrele campaniilor (`lib/newsletter-send.ts`)
 * folosesc aceleași condiții.
 */
export const CUSTOMER_TYPES = {
  abonat: 'Abonat',
  neabonat: 'Neabonat',
  client: 'Client',
  none: 'Fără comandă plătită',
} as const

export type CustomerType = keyof typeof CUSTOMER_TYPES

/** Tipurile după care se poate alege într-o campanie (cei fără comandă plătită nu primesc newsletter). */
export const CAMPAIGN_CUSTOMER_TYPES = ['abonat', 'neabonat', 'client'] as const satisfies readonly CustomerType[]

export const isCustomerType = (value: unknown): value is CustomerType =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(CUSTOMER_TYPES, value)

type Sql = ReturnType<typeof sql>
type Row = Record<string, unknown>
const rowsOf = (result: unknown) => ((result as { rows?: Row[] }).rows ?? []) as Row[]
const list = (values: readonly (string | number)[]) => sql.join(values.map((v) => sql`${v}`), sql`, `)

/** Variantele de abonament (12 plicuri). `lunar` e un singur plic, cumpărat o dată. */
export const SUBSCRIPTION_VARIANTS = ['anual-recurent', 'anual-integral'] as const

/** Liniile cu plicuri. O comandă din altă linie (magazinul) face din cumpărător un „Client”. */
export const ENVELOPE_LINES = ['posta-lunii', 'posta-secreta'] as const

/**
 * Comanda `o` e un abonament în curs: merge încă la Stripe (activ, plată
 * restantă, se oprește la final de perioadă) sau are plicuri plătite încă
 * netrimise. Un plic cu AWB emis a plecat.
 */
export const SUBSCRIPTION_RUNNING: Sql = sql`(
  o."variant"::text IN (${list(SUBSCRIPTION_VARIANTS)})
  AND (
    o."subscription_status" IN ('active', 'past_due', 'canceling')
    OR EXISTS (SELECT 1 FROM "shipments" s WHERE s."order_id" = o."id" AND s."status" = 'pending')
  )
)`

/** Comanda `o` e pentru plicuri (Poșta Lunii sau Poșta Secretă). */
export const ENVELOPE_ORDER: Sql = sql`coalesce(o."product_line"::text, 'posta-lunii') IN (${list(ENVELOPE_LINES)})`

/** Comenzile plătite ale clientului `c` (legate de el sau cu emailul lui), cu filtrele date. */
export function paidOrdersOf(filters: Sql[]): Sql {
  return sql`SELECT 1 FROM "orders" o
    WHERE (o."customer_id" = c."id" OR lower(o."email") = c."email")
      AND o."payment_status" = 'paid'
      ${sql.join(
        filters.map((f) => sql`AND ${f}`),
        sql` `,
      )}`
}

/** Tipul clientului `c`, ca expresie SQL. */
export const CUSTOMER_TYPE_SQL: Sql = sql`(CASE
  WHEN EXISTS (${paidOrdersOf([SUBSCRIPTION_RUNNING])}) THEN 'abonat'
  WHEN EXISTS (${paidOrdersOf([ENVELOPE_ORDER])}) THEN 'neabonat'
  WHEN EXISTS (${paidOrdersOf([])}) THEN 'client'
  ELSE 'none'
END)`

/**
 * Condiția SQL pentru clientul `c` de tipul dat, pe comenzile care îndeplinesc
 * filtrele campaniei. `lineFilter` (produsul ales) se aplică și abonamentului:
 * „Neabonat” la Poșta Secretă poate fi abonat la Poșta Lunii.
 */
export function customerTypeCondition(type: CustomerType, filters: Sql[], lineFilter: Sql[]): Sql {
  switch (type) {
    case 'abonat':
      return sql`EXISTS (${paidOrdersOf([...filters, SUBSCRIPTION_RUNNING])})`
    case 'neabonat':
      return sql`(EXISTS (${paidOrdersOf([...filters, ENVELOPE_ORDER])}) AND NOT EXISTS (${paidOrdersOf([...lineFilter, SUBSCRIPTION_RUNNING])}))`
    case 'client':
      return sql`(EXISTS (${paidOrdersOf(filters)}) AND NOT EXISTS (${paidOrdersOf([ENVELOPE_ORDER])}))`
    case 'none':
      return sql`NOT EXISTS (${paidOrdersOf([])})`
  }
}

/** Ce clienți se recalculează: toți, sau doar cei ai unor comenzi (după id, referință, plată sau plic). */
export type CustomerTypeScope = { orderIds?: number[]; references?: string[]; paymentIds?: number[]; shipmentIds?: number[] }

const ids = (values: number[] | undefined) => (values ?? []).filter((id) => Number.isInteger(id) && id > 0)

function scopeCondition(scope: CustomerTypeScope | undefined): Sql | null {
  if (!scope) return null
  const orderIds = ids(scope.orderIds)
  const references = (scope.references ?? []).filter((ref) => typeof ref === 'string' && ref.length > 0)
  const paymentIds = ids(scope.paymentIds)
  const shipmentIds = ids(scope.shipmentIds)
  const parts: Sql[] = []
  if (orderIds.length) parts.push(sql`t."id" IN (${list(orderIds)})`)
  if (references.length) parts.push(sql`t."reference" IN (${list(references)})`)
  if (paymentIds.length) parts.push(sql`t."id" IN (SELECT p."order_id" FROM "payments" p WHERE p."id" IN (${list(paymentIds)}))`)
  if (shipmentIds.length) parts.push(sql`t."id" IN (SELECT s."order_id" FROM "shipments" s WHERE s."id" IN (${list(shipmentIds)}))`)
  if (!parts.length) return sql`FALSE`
  return sql`EXISTS (
    SELECT 1 FROM "orders" t
    WHERE (t."customer_id" = c."id" OR lower(t."email") = c."email") AND (${sql.join(parts, sql` OR `)})
  )`
}

/**
 * Recalculează tipul clienților și scrie doar unde s-a schimbat. Fără `scope`:
 * toți clienții (cronul zilnic, importul). Cu `scope`: doar clienții comenzilor
 * atinse (webhook-ul Stripe, AWB-urile, expedierea). Întoarce câți și-au schimbat tipul.
 */
export async function refreshCustomerTypes(payload: Payload, scope?: CustomerTypeScope): Promise<number> {
  const where = scopeCondition(scope)
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "customers" AS u SET "customer_type" = x."type"::"enum_customers_customer_type", "updated_at" = now()
    FROM (
      SELECT c."id", ${CUSTOMER_TYPE_SQL} AS "type" FROM "customers" c
      ${where ? sql`WHERE ${where}` : sql``}
    ) AS x
    WHERE u."id" = x."id" AND u."customer_type" IS DISTINCT FROM x."type"::"enum_customers_customer_type"
    RETURNING u."id"`)
  return rowsOf(result).length
}

/** Ca `refreshCustomerTypes`, dar nu aruncă: tipul e informativ, nu are voie să oprească o plată sau un cron. */
export async function refreshCustomerTypesSafely(payload: Payload, scope?: CustomerTypeScope): Promise<number | null> {
  try {
    return await refreshCustomerTypes(payload, scope)
  } catch (error) {
    console.error('[posta-lunii] tipul clienților nu a putut fi recalculat', error)
    return null
  }
}
