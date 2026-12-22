/**
 * Test de fum pentru facturare (F3), doar pe baza de dezvoltare și doar în
 * simulare: orice cerere către SmartBill e blocată în proces, deci nicio
 * factură (nici ciornă) nu poate pleca. Creează comenzi și plăți temporare,
 * verifică stările și șterge tot la final.
 * Rulează: `pnpm payload run src/seed/smoke-invoices.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'

import { issueInvoice, runInvoiceBacklog } from '@/lib/invoicing'
import type { Order, Payment } from '@/payload-types'

const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)

// Nicio cerere către SmartBill, orice ar face codul testat.
const smartbillCalls: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.includes('smartbill.ro')) {
    smartbillCalls.push(url)
    throw new Error('BLOCAT în test: cerere către SmartBill')
  }
  return realFetch(input, init)
}) as typeof fetch

process.env.SMARTBILL_DRY_RUN = '1'
process.env.SMARTBILL_ENABLED = '1'

const payload = await getPayload({ config })
const tag = `smoke-inv-${Date.now()}`
const orders: number[] = []
let failures = 0

const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function makeOrder(data: Partial<Order>): Promise<Order> {
  const order = (await payload.create({
    collection: 'orders',
    overrideAccess: true,
    depth: 0,
    data: {
      reference: `PL-SMOKE-${orders.length}-${Date.now().toString(36).toUpperCase()}`,
      paymentStatus: 'paid',
      source: 'site',
      name: 'Test Factura',
      email: `${tag}@example.com`,
      delivery: { country: 'RO', county: 'TM', city: 'Timișoara', street: 'Str. Test 1' },
      ...data,
    } as never,
  })) as Order
  orders.push(order.id)
  return order
}

/** Numărul următoarei plăți lunare pe fiecare comandă (o comandă nu are două plăți cu același număr). */
const nextSequence = new Map<number, number>()

async function makePayment(order: Order, amount: number, kind: 'initial' | 'renewal' = 'initial', extra: Partial<Payment> = {}): Promise<Payment> {
  const renewalSequence = (nextSequence.get(order.id) ?? 1) + 1
  if (kind === 'renewal') nextSequence.set(order.id, renewalSequence)
  return (await payload.create({
    collection: 'payments',
    overrideAccess: true,
    depth: 0,
    data: {
      order: order.id,
      kind,
      sequence: kind === 'initial' ? 1 : renewalSequence,
      amount,
      currency: 'RON',
      // 15 minute în urmă: destul de veche pentru cron (care așteaptă 10 minute), mai nouă decât orice altă plată din baza de dezvoltare.
      paidAt: new Date(Date.now() - 15 * 60_000).toISOString(),
      stripeKey: `${tag}-${order.id}-${kind}-${Math.random().toString(36).slice(2)}`,
      livemode: false,
      invoiceStatus: 'none',
      ...extra,
    } as never,
  })) as Payment
}

const reload = async (p: Payment) => (await payload.findByID({ collection: 'payments', id: p.id, depth: 0, overrideAccess: true })) as Payment

try {
  // 1. Un plic, Poșta Română: factură simulată, număr SIM-, marcată.
  const o1 = await makeOrder({ productLine: 'posta-lunii', variant: 'lunar', deliveryMethod: 'posta-romana', amount: 60 })
  const p1 = await makePayment(o1, 60)
  const r1 = await issueInvoice(payload, p1.id)
  const d1 = await reload(p1)
  check('un plic 60 lei → simulată', r1.status === 'issued' && d1.invoiceStatus === 'issued' && d1.invoice?.number === `SIM-${p1.id}` && d1.invoice?.dryRun === true, JSON.stringify(r1))
  check('simulată: emailul nu pleacă', r1.status === 'issued' && r1.emailed === false && !d1.invoice?.emailSentAt)

  // 2. A doua emitere a aceleiași plăți: refuzată.
  const r1b = await issueInvoice(payload, p1.id, { manual: true })
  check('a doua emitere refuzată', r1b.status === 'not-started', JSON.stringify(r1b))

  // 3. Abonament Poșta Secretă cu easybox și prima lună gratuită: 15 lei (doar transportul).
  const o3 = await makeOrder({
    productLine: 'posta-secreta',
    variant: 'anual-recurent',
    deliveryMethod: 'sameday-easybox',
    couponCode: 'SMOKEGRATIS',
    delivery: { country: 'RO', county: 'CJ', city: 'Cluj-Napoca', lockerName: 'easybox Test', lockerAddress: 'Str. Easy 2' },
  })
  const r3 = await issueInvoice(payload, (await makePayment(o3, 15)).id)
  check('PS easybox cu cupon 15 lei → simulată', r3.status === 'issued', JSON.stringify(r3))

  // 4. Plata lunară cu Sameday (75) și integral cu Sameday și 10% (810).
  const o4 = await makeOrder({ productLine: 'posta-lunii', variant: 'anual-recurent', deliveryMethod: 'sameday-home' })
  check('plata lunară 75 lei → simulată', (await issueInvoice(payload, (await makePayment(o4, 75, 'renewal')).id)).status === 'issued')
  const o5 = await makeOrder({ productLine: 'posta-lunii', variant: 'anual-integral', deliveryMethod: 'sameday-home', couponCode: 'ZECE' })
  check('integral 810 lei → simulată', (await issueInvoice(payload, (await makePayment(o5, 810)).id)).status === 'issued')

  // 5. 0 lei: fără factură.
  const p6 = await makePayment(o3, 0, 'renewal')
  const r6 = await issueInvoice(payload, p6.id)
  check('0 lei → fără factură', r6.status === 'skipped' && (await reload(p6)).invoiceStatus === 'skipped')

  // 6. Sumă mai mare decât prețul: eroare, fără reîncercare automată.
  const p7 = await makePayment(o1, 75, 'renewal')
  const r7 = await issueInvoice(payload, p7.id)
  const d7 = await reload(p7)
  check('sumă prea mare → eroare, nereîncercabilă', r7.status === 'failed' && d7.invoiceStatus === 'failed' && d7.invoice?.retryable === false, d7.invoice?.error ?? '')

  // 7. Două emiteri simultane: una singură trece.
  const p8 = await makePayment(o4, 75, 'renewal')
  const both = await Promise.all([issueInvoice(payload, p8.id), issueInvoice(payload, p8.id)])
  check('emiteri simultane → una singură', both.filter((r) => r.status === 'issued').length === 1, both.map((r) => r.status).join(', '))

  // 8. „De verificat”: fără confirmare nu se emite; cu confirmare, da.
  const p9 = await makePayment(o4, 75, 'renewal', { invoiceStatus: 'needs-check' } as Partial<Payment>)
  const r9 = await issueInvoice(payload, p9.id, { manual: true })
  const r9b = await issueInvoice(payload, p9.id, { manual: true, force: true })
  check('de verificat → doar cu confirmare', r9.status === 'not-started' && r9b.status === 'issued', `${r9.status}, ${r9b.status}`)

  // 9. Emiterea automată oprită: nu pornește singură, dar merge din admin.
  process.env.SMARTBILL_ENABLED = '0'
  const p10 = await makePayment(o4, 75, 'renewal')
  const r10 = await issueInvoice(payload, p10.id)
  const r10b = await issueInvoice(payload, p10.id, { manual: true })
  check('SMARTBILL_ENABLED=0 → doar manual', r10.status === 'not-started' && r10b.status === 'issued', `${r10.status}, ${r10b.status}`)
  process.env.SMARTBILL_ENABLED = '1'

  // 10. Fără simulare, o plată de test nu ajunge la SmartBill.
  process.env.SMARTBILL_DRY_RUN = '0'
  const p11 = await makePayment(o4, 75, 'renewal')
  const r11 = await issueInvoice(payload, p11.id, { manual: true })
  process.env.SMARTBILL_DRY_RUN = '1'
  // Definitiv: o plată de test nu va primi niciodată factură reală, deci cronul nu o mai reia.
  check('plată de test + emitere reală → refuzată, „fără factură”', r11.status === 'not-started' && (await reload(p11)).invoiceStatus === 'skipped', JSON.stringify(r11))

  // 11. Cronul: reia o eroare trecătoare și o plată rămasă în urmă după SMARTBILL_FROM.
  const p12 = await makePayment(o4, 75, 'renewal', { invoiceStatus: 'failed', invoice: { retryable: true, attempts: 1, error: 'conexiune' } } as Partial<Payment>)
  const p13 = await makePayment(o4, 75, 'renewal')
  // Doar plățile acestui test (celelalte plăți de test din baza de dezvoltare rămân neatinse).
  process.env.SMARTBILL_FROM = new Date(Date.now() - 16 * 60_000).toISOString()
  const cron = await runInvoiceBacklog(payload)
  const [d12, d13] = [await reload(p12), await reload(p13)]
  check('cron: eroarea trecătoare reluată', d12.invoiceStatus === 'issued' && d12.invoice?.attempts === 2, JSON.stringify(cron))
  check('cron: plata rămasă în urmă facturată', d13.invoiceStatus === 'issued')
  check('cron: nu atinge erorile definitive', (await reload(p7)).invoiceStatus === 'failed')

  check('nicio cerere către SmartBill', smartbillCalls.length === 0, smartbillCalls.join(', '))
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția.
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  delete process.env.SMARTBILL_FROM
  for (const id of orders) {
    await payload.delete({ collection: 'payments', where: { order: { equals: id } }, overrideAccess: true })
    await payload.delete({ collection: 'shipments', where: { order: { equals: id } }, overrideAccess: true })
    await payload.delete({ collection: 'orders', id, overrideAccess: true })
  }
  const left = await payload.count({ collection: 'orders', where: { email: { equals: `${tag}@example.com` } }, overrideAccess: true })
  console.log(`curățat: ${orders.length} comenzi; rămase: ${left.totalDocs}`)
  console.log(failures ? `${failures} verificări au eșuat` : 'toate verificările au trecut')
  process.exit(failures ? 1 : 0)
}
