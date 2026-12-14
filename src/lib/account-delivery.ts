import type { Payload } from 'payload'

import type { Order } from '@/payload-types'

import { deliveryText, REGION_COUNTRIES, validateDelivery, type CheckoutErrors, type DeliveryInput } from './checkout-form'
import { HOME_COUNTRY } from './countries'
import { editionLabel } from './editions'
import { deliveryChangedEmail } from './email'
import { lockerById, type LockerResult } from './lockers'
import { notifyAdmin, notifyCustomer, orderAdminPath } from './notify'
import { DELIVERY_METHODS, isDeliveryMethod, type DeliveryMethod } from './pricing'
import { findCounty } from './ro-counties'

/**
 * Schimbarea adresei sau a easybox-ului din cont (F4-3). Prețul nu se schimbă
 * de aici: clientul rămâne la aceeași metodă, cu o singură excepție — între
 * „Sameday, la adresă” și „Sameday, la easybox” (același preț). Trecerea între
 * Poșta Română și Sameday schimbă transportul din abonament și o face adminul
 * (§4.7 din PLAN.md). Plicurile fără AWB primesc noua adresă (hook-ul comenzii).
 */

/** Metodele între care poate alege clientul, plecând de la cea a comenzii. */
export function allowedMethods(current: string | null | undefined): DeliveryMethod[] {
  const method = isDeliveryMethod(current) ? current : 'posta-romana'
  return method === 'sameday-home' || method === 'sameday-easybox' ? ['sameday-home', 'sameday-easybox'] : [method]
}

export type DeliveryChange = { ok: true; awbNote: string | null } | { ok: false; errors: CheckoutErrors; message?: string }

export async function changeDelivery(payload: Payload, order: Order, input: DeliveryInput): Promise<DeliveryChange> {
  // Pagina ascunde formularul pentru comenzile rambursate sau anulate; acțiunea se poate apela și direct.
  if (order.paymentStatus !== 'paid' || order.status === 'cancelled') return { ok: false, errors: {}, message: 'Livrarea acestei comenzi nu mai poate fi schimbată. Scrie-ne și te ajutăm.' }
  const allowed = allowedMethods(order.deliveryMethod)
  if (!allowed.includes(input.method)) return { ok: false, errors: { method: 'Pentru altă metodă de livrare, scrie-ne: se schimbă și prețul transportului.' } }
  // Țara rămâne de aceeași parte: România (Poșta Română, Sameday) sau străinătate (internațional, același preț oriunde).
  const international = input.method === 'posta-international'
  if (international === (input.country === HOME_COUNTRY)) {
    return { ok: false, errors: { country: international ? 'Pentru o adresă din România, scrie-ne: se schimbă prețul transportului.' : 'Pentru o adresă din afara României, scrie-ne.' } }
  }

  const errors = validateDelivery(input)
  if (Object.keys(errors).length) return { ok: false, errors }

  let locker: LockerResult | null = null
  if (input.method === 'sameday-easybox') {
    locker = await lockerById(payload, input.lockerId!)
    if (!locker) return { ok: false, errors: { lockerId: 'Easybox-ul ales nu mai este disponibil. Alege altul, te rog.' } }
  }

  const before = { method: order.deliveryMethod ?? 'posta-romana', address: order.shippingAddress ?? '' }
  const county = input.country === HOME_COUNTRY ? findCounty(locker?.county ?? input.county) : null
  const shippingAddress = deliveryText(input, locker)
  const updated = (await payload.update({
    collection: 'orders',
    id: order.id,
    overrideAccess: true,
    depth: 0,
    data: {
      name: input.name,
      phone: input.phone,
      deliveryMethod: input.method,
      shippingAddress,
      delivery: locker
        ? {
            country: HOME_COUNTRY,
            county: county?.code ?? locker.county ?? null,
            city: locker.city ?? null,
            postalCode: locker.postalCode ?? null,
            street: null,
            details: null,
            pickupPoint: locker.id,
            lockerId: locker.lockerId,
            lockerName: locker.name,
            lockerAddress: locker.address,
          }
        : {
            country: input.country,
            county: county?.code ?? (REGION_COUNTRIES.has(input.country) ? input.county : null),
            city: input.city,
            postalCode: input.postalCode,
            street: input.street,
            details: input.details || null,
            pickupPoint: null,
            lockerId: null,
            lockerName: null,
            lockerAddress: null,
          },
    },
  })) as Order

  // Plicurile cu AWB emis au eticheta cu adresa veche: clientul trebuie să știe.
  const atCourier = await payload.find({ collection: 'shipments', where: { and: [{ order: { equals: order.id } }, { status: { equals: 'awb-issued' } }] }, limit: 5, depth: 0, overrideAccess: true })
  const awbNote = atCourier.docs.length
    ? `Plicul din ${atCourier.docs.map((s) => editionLabel(s.edition)).join(', ')} este deja predat curierului cu adresa veche. Dacă trebuie redirecționat, scrie-ne și ne ocupăm noi.`
    : null

  const method = DELIVERY_METHODS[input.method]
  const address = shippingAddress.split('\n').slice(1).join('\n')
  await notifyCustomer(payload, updated.email, deliveryChangedEmail({ name: updated.name, reference: updated.reference, line: updated.productLine === 'posta-secreta' ? 'posta-secreta' : 'posta-lunii', delivery: method, address, awbNote }), 'adresă schimbată din cont')
  await notifyAdmin(payload, {
    title: 'Adresă schimbată din cont',
    intro: `Clientul a schimbat livrarea comenzii ${updated.reference}. Plicurile fără AWB au primit noua adresă.`,
    rows: [
      ['Comanda', updated.reference],
      ['Client', updated.name],
      ['Email', updated.email],
      ['Telefon', updated.phone],
      ['Înainte', `${DELIVERY_METHODS[before.method as DeliveryMethod] ?? before.method}\n${before.address}`],
      ['Acum', `${method}\n${shippingAddress}`],
      ['Plicuri la curier cu adresa veche', atCourier.docs.length ? atCourier.docs.map((s) => `${editionLabel(s.edition)} (AWB ${s.awb})`).join(', ') : null],
    ],
    adminPath: orderAdminPath(updated.id),
  })
  return { ok: true, awbNote }
}
