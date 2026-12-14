import type { Payload, PayloadRequest } from 'payload'

import type { Customer, Order, Payment, Shipment } from '@/payload-types'

import { editionOf, firstEditionFor } from './editions'
import { newUnsubscribeToken, paidOrderTransition, statusAfterPaidOrder, type CheckoutNewsletterChoice } from './newsletter'
import { ensureUnsubscribeToken, writeNewsletterStatus } from './newsletter-status'

/**
 * Înregistrările din jurul unei comenzi — clientul, plățile, plicurile — create
 * o singură dată, oricâte ori ar trimite Stripe același eveniment.
 *
 * Fiecare funcție caută întâi, creează doar ce lipsește și, dacă două cereri
 * simultane creează același lucru, a doua citește ce a creat prima (cheile
 * unice din bază: `customers.email`, `payments.stripeKey`, `shipments.key`).
 */

const relId = (value: number | { id: number } | null | undefined) =>
  value == null ? null : typeof value === 'object' ? value.id : value

async function findOne<T>(payload: Payload, collection: 'customers' | 'payments' | 'shipments', field: string, value: string) {
  const result = await payload.find({
    collection,
    where: { [field]: { equals: value } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (result.docs[0] as T | undefined) ?? null
}

/** Creează; dacă o altă cerere a creat-o între timp (cheie unică), o întoarce pe aceea. */
async function createOnce<T>(create: () => Promise<T>, findExisting: () => Promise<T | null>): Promise<{ doc: T; created: boolean }> {
  try {
    return { doc: await create(), created: true }
  } catch (error) {
    const existing = await findExisting()
    if (existing) return { doc: existing, created: false }
    throw error
  }
}

// ---------------------------------------------------------------------------
// Clienți
// ---------------------------------------------------------------------------

export type CustomerInput = {
  email: string
  name?: string | null
  phone?: string | null
  country?: string | null
  stripeCustomerId?: string | null
  /** Alegerea de pe `/comanda` (F6). Fără ea (Payment Links, import, cont): regula clienților existenți (abonat). */
  newsletter?: CheckoutNewsletterChoice | null
}

/**
 * Clientul cu acest email: îl creează dacă lipsește și completează ce nu are
 * (nume, telefon, clientul Stripe). Nu suprascrie date existente. Starea
 * newsletterului se schimbă doar după regulile din `paidOrderTransition`,
 * verificate la scriere (`writeNewsletterStatus`). Toți apelanții vin dintr-o
 * comandă plătită (webhook, `/comanda`, import, primul acces în cont).
 */
export async function upsertCustomer(payload: Payload, input: CustomerInput): Promise<Customer> {
  const email = input.email.trim().toLowerCase()
  const existing = await findOne<Customer>(payload, 'customers', 'email', email)

  if (existing) {
    const patch: Partial<Customer> = {}
    if (!existing.name && input.name) patch.name = input.name
    if (!existing.phone && input.phone) patch.phone = input.phone
    if (!existing.stripeCustomerId && input.stripeCustomerId) patch.stripeCustomerId = input.stripeCustomerId
    // Newsletterul întâi, în SQL (condiționat de starea din baza de date, nu de copia citită mai sus);
    // `payload.update` de mai jos citește din nou clientul, deci nu scrie peste el.
    const changed = await writeNewsletterStatus(payload, existing.id, paidOrderTransition(input.newsletter))
    if (!existing.newsletter?.unsubscribeToken) await ensureUnsubscribeToken(payload, existing.id)
    if (Object.keys(patch).length) return payload.update({ collection: 'customers', id: existing.id, data: patch, overrideAccess: true, depth: 0 })
    if (changed || !existing.newsletter?.unsubscribeToken) return (await payload.findByID({ collection: 'customers', id: existing.id, depth: 0, overrideAccess: true })) as Customer
    return existing
  }

  const { doc, created } = await createOnce(
    () =>
      payload.create({
        collection: 'customers',
        overrideAccess: true,
        depth: 0,
        data: {
          email,
          name: input.name || undefined,
          phone: input.phone || undefined,
          country: input.country || 'RO',
          stripeCustomerId: input.stripeCustomerId || undefined,
          newsletter: { status: 'none', ...statusAfterPaidOrder('none', input.newsletter), unsubscribeToken: newUnsubscribeToken() },
        },
      }),
    () => findOne<Customer>(payload, 'customers', 'email', email),
  )
  // Altă cerere a creat clientul în aceeași clipă: alegerea de la comandă („Nu vreau”) se aplică oricum.
  if (!created) await writeNewsletterStatus(payload, doc.id, paidOrderTransition(input.newsletter))
  return doc
}

// ---------------------------------------------------------------------------
// Plăți
// ---------------------------------------------------------------------------

export type PaymentInput = {
  order: Order
  /** Factura Stripe (`in_…`) la abonamente, plata (`pi_…`) la plățile unice. */
  stripeKey: string
  stripeInvoiceId?: string | null
  stripePaymentIntentId?: string | null
  amount: number
  currency: string
  paidAt: Date
  kind: 'initial' | 'renewal'
  livemode: boolean
  /** Numărul plății (1…12), dacă e cunoscut din Stripe; altfel plățile salvate + 1. */
  sequence?: number | null
}

export const findPaymentByKey = (payload: Payload, key: string) => findOne<Payment>(payload, 'payments', 'stripeKey', key)

export async function countPayments(payload: Payload, orderId: number) {
  const { totalDocs } = await payload.count({ collection: 'payments', where: { order: { equals: orderId } }, overrideAccess: true })
  return totalDocs
}

async function maxSequence(payload: Payload, orderId: number): Promise<number> {
  const last = await payload.find({ collection: 'payments', where: { order: { equals: orderId } }, sort: '-sequence', limit: 1, depth: 0, overrideAccess: true, select: { sequence: true } })
  return Number((last.docs[0] as { sequence?: number } | undefined)?.sequence ?? 0)
}

/**
 * Plata, o singură dată per `stripeKey`. Numărul plății (1…12) vine din Stripe
 * (`input.sequence`) sau, fără el, din plățile deja înregistrate + 1. O comandă
 * nu are două plăți cu același număr (index unic): dacă numărul e ocupat de
 * altă plată (o numărătoare locală veche, două livrări simultane), plata
 * primește următorul număr liber, cu un avertisment în jurnal.
 */
export async function recordPayment(payload: Payload, input: PaymentInput): Promise<{ payment: Payment; created: boolean }> {
  const existing = await findPaymentByKey(payload, input.stripeKey)
  if (existing) return { payment: existing, created: false }

  const wanted = input.sequence ?? (input.kind === 'initial' ? 1 : (await countPayments(payload, input.order.id)) + 1)
  try {
    return await createPayment(payload, input, wanted)
  } catch (error) {
    const next = (await maxSequence(payload, input.order.id)) + 1
    if (next <= wanted) throw error
    payload.logger.warn(`[posta-lunii] plata ${input.stripeKey}: numărul ${wanted} e ocupat pe comandă, primește ${next}`)
    return createPayment(payload, input, next)
  }
}

async function createPayment(payload: Payload, input: PaymentInput, sequence: number): Promise<{ payment: Payment; created: boolean }> {
  const { doc, created } = await createOnce(
    () =>
      payload.create({
        collection: 'payments',
        overrideAccess: true,
        depth: 0,
        data: {
          order: input.order.id,
          customer: relId(input.order.customer) ?? undefined,
          kind: input.kind,
          sequence,
          amount: input.amount,
          currency: input.currency.toUpperCase(),
          paidAt: input.paidAt.toISOString(),
          stripeKey: input.stripeKey,
          stripeInvoiceId: input.stripeInvoiceId ?? undefined,
          stripePaymentIntentId: input.stripePaymentIntentId ?? undefined,
          livemode: input.livemode,
          invoiceStatus: 'none',
        },
      }),
    () => findPaymentByKey(payload, input.stripeKey),
  )
  return { payment: doc, created }
}

// ---------------------------------------------------------------------------
// Expediții (plicuri)
// ---------------------------------------------------------------------------

/** Destinatarul unui plic, copiat din comandă. */
export function recipientFromOrder(order: Order): Partial<Shipment> {
  const method = order.deliveryMethod ?? 'posta-romana'
  const d = order.delivery ?? {}
  const sameday = method === 'sameday-home' || method === 'sameday-easybox'
  const fallbackAddress = order.shippingAddress ?? undefined
  return {
    carrier: sameday ? 'sameday' : 'posta-romana',
    deliveryType: method === 'sameday-easybox' ? 'easybox' : method === 'posta-international' ? 'international' : 'home',
    recipientName: order.name ?? undefined,
    recipientPhone: order.phone ?? undefined,
    recipientEmail: order.email ?? undefined,
    country: d.country || 'RO',
    county: d.county ?? undefined,
    city: d.city ?? undefined,
    postalCode: d.postalCode ?? undefined,
    address: [d.street, d.details].filter(Boolean).join(', ') || fallbackAddress,
    lockerId: method === 'sameday-easybox' ? (d.lockerId ?? undefined) : undefined,
    lockerName: method === 'sameday-easybox' ? (d.lockerName ?? undefined) : undefined,
    lockerAddress: method === 'sameday-easybox' ? (d.lockerAddress ?? undefined) : undefined,
  }
}

export const shipmentKey = (orderId: number, sequence: number) => `${orderId}:${sequence}`

/** Prima ediție a comenzii: cea salvată, altfel cea de la data comenzii. */
export const orderFirstEdition = (order: Order) => order.firstEdition || firstEditionFor(new Date(order.createdAt))

/**
 * Plicurile `sequences` ale comenzii, create doar dacă lipsesc. Ediția plicului
 * nr. n = prima ediție + (n − 1) luni.
 */
export async function ensureShipments(payload: Payload, order: Order, sequences: number[], payment?: Payment | null): Promise<Shipment[]> {
  if (!sequences.length) return []
  const keys = sequences.map((sequence) => shipmentKey(order.id, sequence))
  const existing = await payload.find({
    collection: 'shipments',
    where: { key: { in: keys } },
    limit: keys.length,
    depth: 0,
    overrideAccess: true,
  })
  const have = new Set(existing.docs.map((doc) => doc.key))
  const first = orderFirstEdition(order)
  const recipient = recipientFromOrder(order)

  const created: Shipment[] = []
  for (const sequence of sequences) {
    const key = shipmentKey(order.id, sequence)
    if (have.has(key)) continue
    const { doc } = await createOnce(
      () =>
        payload.create({
          collection: 'shipments',
          overrideAccess: true,
          depth: 0,
          data: {
            ...recipient,
            key,
            order: order.id,
            customer: relId(order.customer) ?? undefined,
            payment: payment?.id,
            sequence,
            edition: editionOf(first, sequence),
            status: 'pending',
          } as Shipment,
        }),
      () => findOne<Shipment>(payload, 'shipments', 'key', key),
    )
    created.push(doc)
  }
  return [...(existing.docs as Shipment[]), ...created].sort((a, b) => a.sequence - b.sequence)
}

/** Plicurile pe care le deschide prima plată: 1 la un plic și la abonament, 12 la integral. */
export function initialSequences(order: Pick<Order, 'variant' | 'envelopesTotal'>): number[] {
  if (order.variant === 'anual-integral') return Array.from({ length: order.envelopesTotal || 12 }, (_, i) => i + 1)
  return [1]
}

/** Câmpurile comenzii copiate pe plic: dacă unul se schimbă, plicurile neexpediate se actualizează. */
export function deliveryChanged(next: Order, previous: Order): boolean {
  // Doar valorile copiate pe plic (`recipientFromOrder`), nu forma obiectelor (relații populate sau nu).
  const pick = (o: Order) => JSON.stringify(recipientFromOrder(o))
  return pick(next) !== pick(previous)
}

/**
 * Actualizează destinatarul pe plicurile încă neexpediate (după o schimbare de
 * adresă). Nu atinge plicurile cu AWB sau cu o emitere în curs.
 */
export async function refreshPendingShipments(payload: Payload, order: Order, req?: PayloadRequest): Promise<number> {
  const result = await payload.update({
    collection: 'shipments',
    where: {
      and: [{ order: { equals: order.id } }, { status: { equals: 'pending' } }, { awb: { exists: false } }, { awbIssuedAt: { exists: false } }],
    },
    data: recipientFromOrder(order),
    overrideAccess: true,
    depth: 0,
    req,
    context: { shipmentsSync: true },
  })
  return result.docs.length
}
