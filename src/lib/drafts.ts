import type { Payload } from 'payload'

import { notifyAdmin } from './notify'
import { retrieveCheckoutSession } from './stripe'
import { hasStripeKey } from './stripe-api'

/**
 * Ciornele de comandă (F2-11): `/comanda` creează comanda `pending` înainte de
 * plată; dacă plata nu vine, ciorna rămâne. Sesiunea Stripe expiră după 24 de
 * ore, iar metodele de plată cu confirmare întârziată (ex. Klarna) se confirmă
 * în câteva zile, deci după 7 zile o ciornă nu mai poate deveni plătită. Se șterg doar ciornele de pe site, fără plăți și
 * fără plicuri: o comandă plătită nu are cum să fie atinsă.
 */
export const DRAFT_MAX_AGE_DAYS = 7

export async function cleanDrafts(payload: Payload, now: Date = new Date()) {
  const cutoff = new Date(now.getTime() - DRAFT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const drafts = await payload.find({
    collection: 'orders',
    where: { and: [{ paymentStatus: { equals: 'pending' } }, { source: { equals: 'site' } }, { createdAt: { less_than: cutoff } }] },
    limit: 500,
    depth: 0,
    overrideAccess: true,
    select: { reference: true, stripeSessionId: true },
  })
  const deleted: string[] = []
  const kept: string[] = []
  const paidInStripe: string[] = []
  for (const draft of drafts.docs) {
    const { reference = String(draft.id), stripeSessionId } = draft as { reference?: string; stripeSessionId?: string | null }
    const [payments, shipments] = await Promise.all([
      payload.count({ collection: 'payments', where: { order: { equals: draft.id } }, overrideAccess: true }),
      payload.count({ collection: 'shipments', where: { order: { equals: draft.id } }, overrideAccess: true }),
    ])
    if (payments.totalDocs || shipments.totalDocs) {
      kept.push(reference)
      continue
    }
    // Plata a trecut, dar webhook-ul n-a ajuns (endpoint oprit, eroare repetată): comanda nu se șterge.
    if (stripeSessionId && hasStripeKey()) {
      const session = await retrieveCheckoutSession(stripeSessionId).catch(() => null)
      if (!session) {
        // Nu știm dacă s-a plătit (Stripe nu răspunde, sau sesiunea e din alt mediu): o păstrăm.
        payload.logger.warn(`[posta-lunii] ciorna ${reference}: sesiunea Stripe nu a putut fi citită, o păstrez`)
        kept.push(reference)
        continue
      }
      if (session.status === 'complete') {
        paidInStripe.push(reference)
        continue
      }
    }
    await payload.delete({ collection: 'orders', id: draft.id, overrideAccess: true })
    deleted.push(reference)
  }
  if (kept.length) payload.logger.warn(`[posta-lunii] ciorne păstrate: ${kept.join(', ')}`)
  if (paidInStripe.length) {
    await notifyAdmin(payload, {
      title: 'Comenzi plătite, neînregistrate',
      intro: 'Plata acestor comenzi a trecut în Stripe, dar site-ul nu a primit confirmarea (webhook). Retrimite evenimentul checkout.session.completed din Stripe → Webhooks.',
      rows: paidInStripe.map((reference) => ['Comanda', reference] as [string, string]),
    })
  }
  return { cutoff, deleted: deleted.length, kept, paidInStripe }
}
