/**
 * Test de fum pentru AWB (doar pe baza de dezvoltare, cu SAMEDAY_DRY_RUN=1):
 * o comandă cu livrare la adresă și una la easybox, emitere simulată, a doua
 * emitere refuzată, emitere paralelă refuzată, anulare. Localitatea se rezolvă
 * pe nomenclatorul real Sameday (citire). Șterge tot la final.
 * Rulează: `pnpm payload run src/seed/smoke-awb.ts`.
 */
import { sql } from '@payloadcms/db-postgres'
import { getPayload } from 'payload'
import config from '@payload-config'

import { cancelShipmentAwb, issueShipmentAwb, recordExistingAwb, resetStuckAwb } from '@/lib/awb'
import { editionSummary } from '@/lib/shipments-admin'
import { searchLockers } from '@/lib/lockers'
import { samedayDryRun } from '@/lib/sameday'
import type { Shipment } from '@/payload-types'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (!samedayDryRun()) throw new Error('Refuz: SAMEDAY_DRY_RUN trebuie să fie 1 pentru testul de fum.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

const tag = `smokeawb${Date.now()}`
const orderIds: number[] = []
const shipmentIds: number[] = []

async function makeShipment(seq: number, data: Partial<Omit<Shipment, 'id' | 'createdAt' | 'updatedAt'>>) {
  const order = await payload.create({
    collection: 'orders',
    data: { reference: `${tag}-${seq}`, email: 'smoke@example.com', name: 'Test Fum', paymentStatus: 'paid', source: 'site' },
    overrideAccess: true,
  })
  orderIds.push(order.id)
  const shipment = await payload.create({
    collection: 'shipments',
    data: {
      order: order.id,
      key: `${order.id}:1`,
      sequence: 1,
      edition: '2027-01',
      carrier: 'sameday',
      deliveryType: 'home',
      status: 'pending',
      recipientName: 'Test Fum',
      recipientPhone: '0722 123 456',
      recipientEmail: 'smoke@example.com',
      country: 'RO',
      ...data,
    },
    overrideAccess: true,
  })
  shipmentIds.push(shipment.id)
  return shipment
}

try {
  // 1. La adresă, județ ca cod, localitate cu diacritice.
  const home = await makeShipment(1, { deliveryType: 'home', county: 'TM', city: 'Timișoara', postalCode: '300034', address: 'Bd. Revoluției 5' })
  const first = await issueShipmentAwb(payload, home.id)
  check('adresă: AWB simulat emis', first.ok && first.dryRun && first.awb.startsWith('SIM'), first)
  const again = await issueShipmentAwb(payload, home.id)
  check('adresă: a doua emitere refuzată', !again.ok && /deja/.test(again.error), again)
  const cancel = await cancelShipmentAwb(payload, home.id)
  check('adresă: AWB anulat', cancel.ok, cancel)
  const afterCancel = await payload.findByID({ collection: 'shipments', id: home.id, depth: 0, overrideAccess: true })
  check('adresă: înapoi la „de trimis”, fără AWB', afterCancel.status === 'pending' && !afterCancel.awb && /anulat/.test(afterCancel.notes ?? ''))

  // 2. Emitere paralelă (dublu-click): exact una trece.
  const both = await Promise.all([issueShipmentAwb(payload, home.id), issueShipmentAwb(payload, home.id)])
  check('dublu-click: exact o emitere', both.filter((r) => r.ok).length === 1, both.map((r) => (r.ok ? r.awb : r.error)))

  // 3. București: sectorul e localitatea.
  const buc = await makeShipment(2, { deliveryType: 'home', county: 'B', city: 'Sectorul 4', address: 'Șos. Olteniței 2' })
  const bucResult = await issueShipmentAwb(payload, buc.id)
  check('București, Sectorul 4', bucResult.ok, bucResult)

  // 4. Localitate greșită: eroare clară, expediția rămâne de trimis.
  const bad = await makeShipment(3, { deliveryType: 'home', county: 'TM', city: 'Timisoaraxx', address: 'Str. X 1' })
  const badResult = await issueShipmentAwb(payload, bad.id)
  const badAfter = await payload.findByID({ collection: 'shipments', id: bad.id, depth: 0, overrideAccess: true })
  check('localitate greșită: refuz cu motiv', !badResult.ok && /nu există/.test(badResult.error), badResult)
  check('localitate greșită: eroarea salvată, rezervarea eliberată', badAfter.status === 'pending' && !badAfter.awbIssuedAt && Boolean(badAfter.awbError))

  // 5. Easybox: localitatea și județul vin din easybox.
  const [locker] = await searchLockers(payload, { kind: 'text', q: 'cluj napoca', limit: 1 })
  const box = await makeShipment(4, { deliveryType: 'easybox', lockerId: locker.lockerId, lockerName: locker.name })
  const boxResult = await issueShipmentAwb(payload, box.id)
  check(`easybox (${locker.name}, ${locker.city})`, boxResult.ok, boxResult)

  // 6. Poșta Română: fără AWB Sameday.
  const post = await makeShipment(5, { carrier: 'posta-romana', deliveryType: 'home', county: 'TM', city: 'Timișoara', address: 'X' })
  const postResult = await issueShipmentAwb(payload, post.id)
  check('Poșta Română: refuz', !postResult.ok, postResult)

  // 7. Emitere cu rezultat nesigur (funcție oprită la jumătate): plicul rămâne blocat până la verificare.
  const stuck = await makeShipment(6, { deliveryType: 'home', county: 'TM', city: 'Timișoara', postalCode: '300034', address: 'Str. Blocat 1' })
  await payload.db.drizzle.execute(sql`UPDATE "shipments" SET "awb_issued_at" = now() - interval '5 minutes' WHERE "id" = ${stuck.id}`)
  const blocked = await issueShipmentAwb(payload, stuck.id)
  check('blocat: emiterea refuzată, marcată nesigură', !blocked.ok && blocked.uncertain === true, blocked)
  const summary = await editionSummary(payload, '2027-01')
  check('blocat: sumarul îl arată', summary.counts.samedayBlocked >= 1 && Boolean(summary.sameday.find((s) => s.id === stuck.id)?.blocked))
  const unblocked = await resetStuckAwb(payload, stuck.id, 'smoke')
  const reissued = await issueShipmentAwb(payload, stuck.id)
  check('blocat → „nu există” → se poate emite din nou', unblocked.ok && reissued.ok, [unblocked, reissued])
  const fresh = await makeShipment(7, { deliveryType: 'home', county: 'TM', city: 'Timișoara', postalCode: '300034', address: 'Str. Proaspăt 1' })
  await payload.db.drizzle.execute(sql`UPDATE "shipments" SET "awb_issued_at" = now() WHERE "id" = ${fresh.id}`)
  const tooSoon = await resetStuckAwb(payload, fresh.id, 'smoke')
  check('emitere pornită acum: deblocarea refuzată (poate rula încă)', !tooSoon.ok, tooSoon)
  // „Există”: AWB-ul se verifică la Sameday (citire); unul inventat e refuzat.
  const fake = await recordExistingAwb(payload, fresh.id, 'XX0000000000TEST')
  check('„există” cu un AWB inventat → refuzat, plicul neatins', !fake.ok && !(await payload.findByID({ collection: 'shipments', id: fresh.id, depth: 0, overrideAccess: true })).awb, fake)

  // 8. Plicul cu AWB: nu se mută și nu se șterge din formular / API.
  const moved = await payload
    .update({ collection: 'shipments', id: stuck.id, data: { city: 'Arad' }, overrideAccess: true })
    .then(() => 'salvat', (error: Error) => error.message)
  check('cu AWB: adresa nu se schimbă', /Anulează întâi AWB-ul/.test(moved), moved)
  const reverted = await payload
    .update({ collection: 'shipments', id: stuck.id, data: { status: 'pending' }, overrideAccess: true })
    .then(() => 'salvat', (error: Error) => error.message)
  check('cu AWB: nu revine la „De expediat” din formular', /Anulează întâi AWB-ul/.test(reverted), reverted)
  const sent = await payload.update({ collection: 'shipments', id: stuck.id, data: { status: 'sent', notes: 'predat' }, overrideAccess: true })
  check('cu AWB: „Expediat” și notele merg', sent.status === 'sent' && Boolean(sent.awb))
  const viaApi = await payload.update({ collection: 'shipments', id: fresh.id, data: { awb: 'HACK123456' }, overrideAccess: false, user: { id: 0, collection: 'users' } as never })
  check('AWB-ul nu se scrie prin API', !viaApi.awb, viaApi.awb)
  const removed = await payload.delete({ collection: 'shipments', id: stuck.id, overrideAccess: true }).then(() => 'șters', (error: Error) => error.message)
  check('cu AWB: nu se șterge', /Anulează întâi AWB-ul/.test(removed), removed)

  // 9. Comanda cu plicuri nu se șterge.
  const orderOfStuck = typeof stuck.order === 'object' ? stuck.order.id : stuck.order
  const orderRemoved = await payload.delete({ collection: 'orders', id: orderOfStuck, overrideAccess: true }).then(() => 'ștearsă', (error: Error) => error.message)
  check('comanda cu plicuri nu se șterge', /nu se poate șterge/.test(orderRemoved), orderRemoved)

  // 10. Adresa corectată pe comandă ajunge pe plicurile fără AWB, nu și pe cele cu AWB.
  const orderOfFresh = typeof fresh.order === 'object' ? fresh.order.id : fresh.order
  await payload.db.drizzle.execute(sql`UPDATE "shipments" SET "awb_issued_at" = NULL WHERE "id" = ${fresh.id}`)
  await payload.update({
    collection: 'orders',
    id: orderOfFresh,
    data: { name: 'Nume Corectat', phone: '0733 000 111', deliveryMethod: 'sameday-home', delivery: { country: 'RO', county: 'TM', city: 'Timișoara', postalCode: '300035', street: 'Str. Nouă 2' } },
    overrideAccess: true,
  })
  const freshAfter = await payload.findByID({ collection: 'shipments', id: fresh.id, depth: 0, overrideAccess: true })
  check('adresa nouă pe plicul fără AWB', freshAfter.recipientName === 'Nume Corectat' && freshAfter.postalCode === '300035', [freshAfter.recipientName, freshAfter.postalCode, freshAfter.address])
  await payload.update({ collection: 'orders', id: orderOfStuck, data: { name: 'Alt Nume' }, overrideAccess: true })
  const stuckAfter = await payload.findByID({ collection: 'shipments', id: stuck.id, depth: 0, overrideAccess: true })
  check('plicul cu AWB păstrează destinatarul de pe etichetă', stuckAfter.recipientName === 'Test Fum', stuckAfter.recipientName)
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția.
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  if (shipmentIds.length) {
    // Plicurile cu AWB (simulat) nu se pot șterge din Payload: în test, AWB-ul se scoate direct.
    await payload.db.drizzle.execute(sql`UPDATE "shipments" SET "awb" = NULL WHERE "id" IN (${sql.join(shipmentIds.map((id) => sql`${id}`), sql`, `)})`)
    await payload.delete({ collection: 'shipments', where: { id: { in: shipmentIds } }, overrideAccess: true })
  }
  if (orderIds.length) await payload.delete({ collection: 'orders', where: { id: { in: orderIds } }, overrideAccess: true })
  const left = await payload.count({ collection: 'orders', where: { reference: { like: tag } }, overrideAccess: true })
  check('curățenie', left.totalDocs === 0)
}
process.exit()
