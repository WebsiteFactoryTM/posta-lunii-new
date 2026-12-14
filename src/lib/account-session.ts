import { cookies } from 'next/headers'
import { getPayload } from 'payload'
import config from '@payload-config'
import { cache } from 'react'

import type { Customer } from '@/payload-types'

import { bumpSessionVersion } from './account-login'
import { accountKey, SESSION_COOKIE, SESSION_DAYS, signSession, verifySession } from './account-token'

/**
 * Sesiunea clientului în paginile `/cont` (F4-1): cookie `httpOnly`, semnat,
 * valabil 30 de zile. Clientul se recitește din bază la fiecare cerere, deci un
 * cont ieșit (versiune nouă) sau șters nu mai deschide nimic.
 */

/** Contul se lansează odată cu checkout-ul de pe site (V1, Faza 5). */
export const accountEnabled = () => process.env.CHECKOUT_ONSITE === '1'

const key = () => accountKey(process.env.PAYLOAD_SECRET)
const nowSeconds = () => Math.floor(Date.now() / 1000)

/** Clientul conectat, o singură dată pe cerere (`cache`), sau `null`. */
export const currentCustomer = cache(async (): Promise<Customer | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  const claims = verifySession(key(), token, nowSeconds())
  if (!claims) return null
  const payload = await getPayload({ config })
  const customer = (await payload.findByID({ collection: 'customers', id: claims.customerId, depth: 0, overrideAccess: true, disableErrors: true })) as Customer | null
  if (!customer || Number(customer.login?.sessionVersion ?? 0) !== claims.version) return null
  return customer
})

/** Pornește sesiunea (după un cod corect). Doar din acțiuni de server. */
export async function startSession(customerId: number, version: number) {
  const expiresAt = nowSeconds() + SESSION_DAYS * 86_400
  ;(await cookies()).set(SESSION_COOKIE, signSession(key(), { customerId, version, expiresAt }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  })
}

/** „Ieși din cont”: șterge cookie-ul și invalidează toate sesiunile clientului. */
export async function endSession(customer: Customer | null) {
  if (customer) await bumpSessionVersion(await getPayload({ config }), customer.id)
  ;(await cookies()).delete(SESSION_COOKIE)
}
