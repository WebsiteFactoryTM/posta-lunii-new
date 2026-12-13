/**
 * Test de fum pentru „Expedițiile lunii” (doar pe baza de dezvoltare, cu
 * SAMEDAY_DRY_RUN=1): o ediție viitoare cu plicuri Poșta Română, internațional,
 * Sameday la adresă și la easybox; sumarul, exportul CSV, emiterea în lot
 * (simulată) și refuzul etichetelor pentru AWB-uri simulate.
 *
 * Rulează: `pnpm payload run src/seed/smoke-admin.ts`. Cu `KEEP=1` datele rămân
 * (pentru o privire în /admin); le ștergi rulând din nou fără `KEEP`, cu `CLEAN=1`.
 */
import { sql } from '@payloadcms/db-postgres'
import { getPayload } from 'payload'
import config from '@payload-config'

import { issueShipmentAwb } from '@/lib/awb'
import { addMonths, type Edition } from '@/lib/editions'
import { searchLockers } from '@/lib/lockers'
import { samedayDryRun } from '@/lib/sameday'
import { dispatchEdition, editionSummary, postaRomanaCsv, toCsv } from '@/lib/shipments-admin'
import type { Shipment } from '@/payload-types'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (!samedayDryRun()) throw new Error('Refuz: SAMEDAY_DRY_RUN trebuie să fie 1 pentru testul de fum.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

const PREFIX = 'SMOKE-ADMIN-'

async function cleanup() {
  const orders = await payload.find({ collection: 'orders', where: { reference: { like: PREFIX } }, limit: 100, depth: 0, overrideAccess: true })
  for (const order of orders.docs) {
    // Plicurile cu AWB (simulat) nu se pot șterge din Payload: în test, AWB-ul se scoate direct.
    await payload.db.drizzle.execute(sql`UPDATE "shipments" SET "awb" = NULL WHERE "order_id" = ${order.id}`)
    await payload.delete({ collection: 'shipments', where: { order: { equals: order.id } }, overrideAccess: true })
    await payload.delete({ collection: 'orders', id: order.id, overrideAccess: true })
  }
  return orders.docs.length
}

if (process.env.CLEAN === '1') {
  console.log(`curățat: ${await cleanup()} comenzi de test`)
  process.exit()
}

await cleanup()

// O ediție la un an distanță: nu se amestecă cu plicurile reale copiate din producție.
const edition: Edition = addMonths(dispatchEdition(), 12)
const [locker] = await searchLockers(payload, { kind: 'text', q: 'cluj' })
if (!locker) throw new Error('Nu am găsit niciun easybox în Cluj (rulează sync-lockers).')

type Fixture = { name: string; method: string; shipment: Partial<Omit<Shipment, 'id' | 'createdAt' | 'updatedAt'>> }
const fixtures: Fixture[] = [
  { name: 'Ana Popescu', method: 'posta-romana', shipment: { carrier: 'posta-romana', deliveryType: 'home', county: 'Timiș', city: 'Timișoara', postalCode: '300001', address: 'Str. Lunii 1\nBl. A, Ap. 2' } },
  { name: 'Ion "Nelu" Ionescu', method: 'posta-romana', shipment: { carrier: 'posta-romana', deliveryType: 'home', county: 'Iași', city: 'Iași', postalCode: '700001', address: 'Bd. Ștefan cel Mare 10; et. 3' } },
  { name: 'Maria Schmidt', method: 'posta-international', shipment: { carrier: 'posta-romana', deliveryType: 'international', country: 'AT', city: 'Wien', postalCode: '1010', address: 'Stephansplatz 1' } },
  { name: 'Elena Dumitru', method: 'sameday-home', shipment: { carrier: 'sameday', deliveryType: 'home', county: 'TM', city: 'Timișoara', postalCode: '300222', address: 'Str. Aradului 5' } },
  { name: 'Radu Pop', method: 'sameday-easybox', shipment: { carrier: 'sameday', deliveryType: 'easybox', lockerId: locker.lockerId, lockerName: locker.name, lockerAddress: locker.address, city: locker.city, county: locker.county } },
  { name: 'Oraș Greșit', method: 'sameday-home', shipment: { carrier: 'sameday', deliveryType: 'home', county: 'TM', city: 'Timisoaraxx', postalCode: '300001', address: 'Str. Test 1' } },
]

const ids: number[] = []
for (const [index, f] of fixtures.entries()) {
  const order = await payload.create({
    collection: 'orders',
    overrideAccess: true,
    data: {
      reference: `${PREFIX}${index + 1}`,
      name: f.name,
      email: `smoke-admin-${index + 1}@example.com`,
      phone: '0722123456',
      paymentStatus: 'paid',
      source: 'site',
      productLine: 'posta-lunii',
      variant: 'lunar',
      deliveryMethod: f.method as 'posta-romana',
      amount: f.method.startsWith('sameday') ? 80 : f.method === 'posta-international' ? 75 : 60,
      planAmount: 60,
      shippingAmount: f.method.startsWith('sameday') ? 20 : f.method === 'posta-international' ? 15 : 0,
      envelopesTotal: 1,
      firstEdition: edition,
    },
  })
  const shipment = await payload.create({
    collection: 'shipments',
    overrideAccess: true,
    data: {
      order: order.id,
      edition,
      sequence: 1,
      key: `${order.id}:1`,
      status: 'pending',
      recipientName: f.name,
      recipientPhone: '0722123456',
      recipientEmail: `smoke-admin-${index + 1}@example.com`,
      country: 'RO',
      ...f.shipment,
    } as Omit<Shipment, 'id' | 'createdAt' | 'updatedAt'>,
  })
  ids.push(shipment.id)
}

const before = await editionSummary(payload, edition)
check('sumar: 2 Poșta Română, 1 internațional, 3 Sameday fără AWB', before.counts.postaRomana === 2 && before.counts.international === 1 && before.counts.samedayPending === 3, before.counts)
check('sumar: rândurile Sameday', before.sameday.length === 3)

const { csv, count } = await postaRomanaCsv(payload, edition)
const lines = csv.trim().split('\r\n')
check('CSV: BOM, antet și 3 rânduri', csv.startsWith('﻿') && count === 3 && lines.length === 4, lines[0])
check('CSV: România înaintea străinătății', lines[3].includes('Austria') || lines[3].includes('AT'), lines.slice(1))
check('CSV: ghilimele și „;” escapate', csv.includes('"Ion ""Nelu"" Ionescu"') && csv.includes('"Bd. Ștefan cel Mare 10; et. 3"'))
check('CSV: adresa pe un singur rând', lines.every((line) => !line.includes('\n')) && csv.includes('Str. Lunii 1, Bl. A, Ap. 2'))
check('toCsv: celule goale', toCsv([['a', ''], ['', 'b']]) === '﻿a;\r\n;b\r\n')

// Emiterea în lot, cum o face interfața: un AWB după altul.
const results = []
for (const row of before.sameday) results.push(await issueShipmentAwb(payload, row.id))
const okCount = results.filter((r) => r.ok).length
const failed = results.find((r) => !r.ok)
check('lot: 2 emise (simulat), 1 refuzată cu motiv', okCount === 2 && Boolean(failed && !failed.ok && /localit/i.test(failed.error)), results)

const after = await editionSummary(payload, edition)
check('sumar după lot: 1 fără AWB, 2 cu AWB', after.counts.samedayPending === 1 && after.counts.samedayIssued === 2, after.counts)
check('sumar: eroarea rămâne pe rând', Boolean(after.sameday.find((s) => s.status === 'pending')?.awbError))

if (process.env.KEEP === '1') {
  console.log(`date păstrate pentru /admin: ediția ${edition}, comenzile ${PREFIX}1…${fixtures.length}. Curăță cu CLEAN=1.`)
} else {
  console.log(`curățat: ${await cleanup()} comenzi de test`)
}
process.exit()
