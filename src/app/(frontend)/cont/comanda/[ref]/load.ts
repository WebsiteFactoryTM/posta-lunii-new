import { notFound, redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import { loadOrderView, ownedOrder } from '@/lib/account'
import { currentCustomer } from '@/lib/account-session'

/**
 * Comanda paginilor de acțiune (`/cont/comanda/<ref>/…`): clientul trebuie să fie
 * conectat (altfel, conectarea și înapoi aici) și comanda să fie a lui.
 */
export async function pageOrder(reference: string, page: string) {
  const path = `/cont/comanda/${reference}/${page}`
  const customer = await currentCustomer()
  if (!customer) redirect(`/cont?${new URLSearchParams({ dupa: path })}`)
  const payload = await getPayload({ config })
  const order = await ownedOrder(payload, customer, reference)
  if (!order) notFound()
  const { view, facts } = await loadOrderView(payload, order)
  return { customer, order, view, facts }
}
