/**
 * Proba reală Sameday (F2-2 / F2-8), cu acordul proprietarului: un AWB real la
 * easybox, eticheta PDF descărcată, apoi AWB-ul anulat imediat. Destinatarul e
 * firma însăși (emailul firmei, telefonul persoanei de contact din punctul de
 * ridicare Sameday), ca nicio notificare să nu ajungă la un străin.
 *
 * Doar pe ramura dev, doar cu `CONFIRM_REAL_AWB=1`. Rulează:
 * `CONFIRM_REAL_AWB=1 LABEL_OUT=<cale.pdf> pnpm payload run src/seed/real-awb.ts`.
 */
import { writeFileSync } from 'node:fs'

import { getPayload } from 'payload'
import config from '@payload-config'

import { cancelShipmentAwb, issueShipmentAwb, shipmentLabel } from '@/lib/awb'
import { COMPANY } from '@/lib/legal'
import { searchLockers } from '@/lib/lockers'
import { samedaySettings } from '@/lib/sameday'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (process.env.CONFIRM_REAL_AWB !== '1') throw new Error('Refuz: lipsește CONFIRM_REAL_AWB=1 (AWB real, cu acordul proprietarului).')

/** Telefonul persoanei de contact din punctul de ridicare (citire din Sameday). */
async function pickupContactPhone(): Promise<string> {
  const base = process.env.SAMEDAY_API_URL || 'https://api.sameday.ro'
  const auth = await fetch(`${base}/api/authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Auth-Username': process.env.SAMEDAY_USERNAME!, 'X-Auth-Password': process.env.SAMEDAY_PASSWORD! },
    body: 'remember_me=true',
  }).then((r) => r.json() as Promise<{ token?: string }>)
  if (!auth.token) throw new Error('Autentificarea Sameday a eșuat.')
  const points = await fetch(`${base}/api/client/pickup-points?countPerPage=50`, { headers: { 'X-AUTH-TOKEN': auth.token, Accept: 'application/json' } }).then(
    (r) => r.json() as Promise<{ data?: Array<{ id: number; pickupPointContactPerson?: Array<{ phoneNumber?: string; defaultContactPerson?: boolean }> }> }>,
  )
  const point = points.data?.find((p) => p.id === samedaySettings().pickupPointId)
  const contacts = point?.pickupPointContactPerson ?? []
  const phone = (contacts.find((c) => c.defaultContactPerson) ?? contacts[0])?.phoneNumber
  if (!phone) throw new Error('Punctul de ridicare nu are telefon de contact.')
  return phone
}

process.env.SAMEDAY_DRY_RUN = '0'
const tag = `REALAWB-${Date.now()}`
const phone = await pickupContactPhone()
console.log(`destinatar: ${COMPANY.email}, telefon …${phone.slice(-3)} (contactul punctului de ridicare)`)

const [locker] = await searchLockers(payload, { kind: 'text', q: 'timisoara calea aradului', limit: 1 })
const order = await payload.create({
  collection: 'orders',
  data: { reference: tag, email: COMPANY.email, name: 'TEST AWB Posta Lunii', paymentStatus: 'paid', source: 'site', notes: 'Proba reală Sameday, anulată imediat.' },
  overrideAccess: true,
})
const shipment = await payload.create({
  collection: 'shipments',
  data: {
    order: order.id,
    key: `${order.id}:1`,
    sequence: 1,
    edition: '2027-01',
    carrier: 'sameday',
    deliveryType: 'easybox',
    status: 'pending',
    lockerId: locker.lockerId,
    lockerName: locker.name,
    recipientName: 'TEST AWB Posta Lunii',
    recipientPhone: phone,
    recipientEmail: COMPANY.email,
    country: 'RO',
  },
  overrideAccess: true,
})

let issued: string | null = null
try {
  const result = await issueShipmentAwb(payload, shipment.id)
  if (!result.ok) throw new Error(`emiterea a eșuat: ${result.error}`)
  if (result.dryRun) throw new Error('AWB-ul a ieșit simulat (SAMEDAY_DRY_RUN nu e 0).')
  issued = result.awb
  console.log(`AWB REAL emis: ${result.awb} — cost raportat de Sameday: ${result.cost} lei — easybox: ${locker.name}`)

  const label = await shipmentLabel(payload, shipment.id)
  if ('error' in label) throw new Error(`eticheta: ${label.error}`)
  const header = new TextDecoder().decode(label.pdf.slice(0, 5))
  if (process.env.LABEL_OUT) writeFileSync(process.env.LABEL_OUT, label.pdf)
  console.log(`eticheta: ${header === '%PDF-' ? 'PDF valid' : `NU e PDF (${header})`}, ${label.pdf.length} octeți${process.env.LABEL_OUT ? `, salvată în ${process.env.LABEL_OUT}` : ''}`)
} finally {
  if (issued) {
    const cancel = await cancelShipmentAwb(payload, shipment.id)
    console.log(cancel.ok ? `AWB ${issued} ANULAT la Sameday` : `ATENȚIE: anularea AWB ${issued} a eșuat: ${cancel.error} — anulează-l manual în eAWB`)
  }
  await payload.delete({ collection: 'shipments', id: shipment.id, overrideAccess: true })
  await payload.delete({ collection: 'orders', id: order.id, overrideAccess: true })
  console.log('comanda și expediția de probă au fost șterse din baza dev')
}
process.exit()
