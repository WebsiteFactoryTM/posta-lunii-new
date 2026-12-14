import type { Payload } from 'payload'

import type { Customer } from '@/payload-types'

import { choiceTransition, isUnsubscribeToken } from './newsletter'
import { TEST_UNSUBSCRIBE_TOKEN } from './newsletter-email'
import { writeNewsletterStatus } from './newsletter-status'

/**
 * Alegerea clientului despre newsletter (F6-1): din linkul de dezabonare (fără
 * cont, după token) sau din `/cont`. Scrierea: `writeNewsletterStatus` (o
 * instrucțiune SQL, cu data și temeiul). Emailurile despre comenzi și facturi
 * nu depind de această alegere.
 */

export async function customerByUnsubscribeToken(payload: Payload, token: unknown): Promise<Customer | null> {
  if (!isUnsubscribeToken(token)) return null
  const found = await payload.find({
    collection: 'customers',
    where: { 'newsletter.unsubscribeToken': { equals: token } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs[0] as Customer | undefined) ?? null
}

/** Abonare (la cererea clientului, temei „account”) sau dezabonare. `false` = era deja așa. */
export function setNewsletterChoice(payload: Payload, customer: Pick<Customer, 'id'>, subscribe: boolean): Promise<boolean> {
  return writeNewsletterStatus(payload, customer.id, choiceTransition(subscribe))
}

export type TokenUnsubscribe = 'done' | 'already' | 'invalid' | 'test'

/** Dezabonarea din email (pagina `/dezabonare` și POST-ul RFC 8058 de la Gmail / Yahoo). */
export async function unsubscribeByToken(payload: Payload, token: unknown): Promise<TokenUnsubscribe> {
  if (token === TEST_UNSUBSCRIBE_TOKEN) return 'test'
  const customer = await customerByUnsubscribeToken(payload, token)
  if (!customer) return 'invalid'
  if (!(await setNewsletterChoice(payload, customer, false))) return 'already'
  payload.logger.info(`[posta-lunii] newsletter: clientul ${customer.id} s-a dezabonat din email`)
  return 'done'
}
