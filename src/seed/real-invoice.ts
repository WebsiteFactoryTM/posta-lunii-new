/**
 * Proba reală SmartBill (F3-6), cu acordul proprietarului (13.12):
 *
 * 1. o **ciornă** (fără număr din serie): validează factura în SmartBill. Rămâne
 *    la „Ciorne” în SmartBill (API-ul nu o poate șterge, n-are număr): se șterge
 *    din interfață;
 * 2. o **factură reală** pe seria din `.env.local`, prin aceeași funcție ca în
 *    producție (`issueInvoice`: corpul, emiterea, PDF-ul, emailul), apoi
 *    **ștearsă imediat** prin API. SmartBill șterge doar ultima factură din
 *    serie: scriptul verifică numărul seriei înainte și după.
 *
 * Comanda de probă: abonament lunar, Sameday la easybox, cod de reducere (linia
 * de reducere apare pe factură). Clientul e de probă, emailul e al firmei.
 * Doar pe ramura dev, doar cu `CONFIRM_REAL_INVOICE=1`. Rulează:
 * `CONFIRM_REAL_INVOICE=1 PDF_OUT=<cale.pdf> pnpm payload run src/seed/real-invoice.ts`.
 */
import { writeFileSync } from 'node:fs'

import { getPayload } from 'payload'
import config from '@payload-config'

import { buildInvoiceBody, invoiceIssueDate, invoicePlan } from '@/lib/invoice-body'
import { issueInvoice } from '@/lib/invoicing'
import { COMPANY } from '@/lib/legal'
import { searchLockers } from '@/lib/lockers'
import { smartbillInvoicePdf, smartbillSettings } from '@/lib/smartbill'
import type { Order, Payment } from '@/payload-types'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (process.env.CONFIRM_REAL_INVOICE !== '1') throw new Error('Refuz: lipsește CONFIRM_REAL_INVOICE=1 (factură reală, cu acordul proprietarului).')

const BASE_URL = 'https://ws.smartbill.ro/SBORO/api'
const { cif, series, email, token } = smartbillSettings()
const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`

type SmartBillReply = { errorText?: string; message?: string; number?: string; series?: string; list?: Array<{ name: string; nextNumber: number }> }

async function smartbill(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string>, body?: unknown): Promise<SmartBillReply> {
  const url = new URL(`${BASE_URL}${path}`)
  url.search = new URLSearchParams({ ...params }).toString()
  const response = await fetch(url, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  try {
    return JSON.parse(text) as SmartBillReply
  } catch {
    return { errorText: `HTTP ${response.status}: ${text.slice(0, 200)}` }
  }
}

/** Următorul număr al seriei (citire). */
async function nextNumber(): Promise<number> {
  const reply = await smartbill('GET', '/series', { cif, type: 'f' })
  const found = reply.list?.find((s) => s.name === series)
  if (!found) throw new Error(`Seria ${series} nu apare în SmartBill (${reply.errorText || 'fără listă'}).`)
  return found.nextNumber
}

const tag = `REALINV-${Date.now().toString(36).toUpperCase()}`
let orderId: number | null = null
let paymentId: number | null = null
let issuedNumber: string | null = null

try {
  const before = await nextNumber()
  console.log(`seria ${series}: următorul număr ${before}`)

  const [locker] = await searchLockers(payload, { kind: 'text', q: 'timisoara calea aradului', limit: 1 })
  const order = (await payload.create({
    collection: 'orders',
    overrideAccess: true,
    depth: 0,
    data: {
      reference: tag,
      paymentStatus: 'paid',
      source: 'site',
      livemode: true,
      productLine: 'posta-lunii',
      variant: 'anual-recurent',
      deliveryMethod: 'sameday-easybox',
      planAmount: 55,
      shippingAmount: 20,
      discountAmount: 5.5,
      amount: 69.5,
      couponCode: 'PROBA10',
      envelopesTotal: 12,
      name: 'PROBA factura Posta Lunii (se sterge)',
      email: COMPANY.email,
      delivery: { country: 'RO', county: 'TM', city: 'Timișoara', lockerId: locker.lockerId, lockerName: locker.name, lockerAddress: locker.address },
      notes: 'Proba reală SmartBill (F3-6), ștearsă imediat.',
    },
  })) as Order
  orderId = order.id
  const payment = (await payload.create({
    collection: 'payments',
    overrideAccess: true,
    depth: 0,
    data: { order: order.id, kind: 'initial', sequence: 1, amount: 69.5, currency: 'ron', paidAt: new Date().toISOString(), stripeKey: `probe_${tag}`, livemode: true, invoiceStatus: 'none' },
  })) as Payment
  paymentId = payment.id

  // 1. Ciorna: aceeași factură, fără număr.
  const plan = invoicePlan(order, payment)
  if (plan.kind !== 'invoice') throw new Error(`factura nu se poate construi: ${plan.reason}`)
  const draftBody = buildInvoiceBody(order, plan, { cif, series, issueDate: invoiceIssueDate(), draft: true })
  console.log(`linii: ${draftBody.products.map((p) => ('discountValue' in p ? `${p.name} ${p.discountValue}` : `${p.name} ${p.quantity}×${p.price}`)).join(' + ')}`)
  const draft = await smartbill('POST', '/invoice/v2', {}, draftBody)
  if (draft.errorText) throw new Error(`ciorna a fost refuzată: ${draft.errorText}`)
  console.log(`CIORNĂ creată: ${draft.message || 'fără mesaj'} (număr: „${draft.number ?? ''}”)`)
  const afterDraft = await nextNumber()
  if (afterDraft !== before) throw new Error(`seria s-a mutat după ciornă (${before} → ${afterDraft}): oprit înainte de factura reală.`)

  // 2. Factura reală, prin fluxul din producție.
  process.env.SMARTBILL_DRY_RUN = '0'
  const outcome = await issueInvoice(payload, payment.id, { manual: true, force: true })
  if (outcome.status !== 'issued') throw new Error(`emiterea nu a mers: ${JSON.stringify(outcome)}`)
  if (outcome.dryRun) throw new Error('factura a ieșit simulată (SMARTBILL_DRY_RUN nu e 0).')
  issuedNumber = outcome.number
  console.log(`FACTURĂ REALĂ emisă: ${outcome.series} ${outcome.number} (așteptat ${before}); email construit: ${outcome.emailed ? 'da' : 'nu (fără RESEND_API_KEY local)'}`)
  if (Number(outcome.number) !== before) console.log('ATENȚIE: numărul nu e cel așteptat — altă factură a apărut între timp.')

  const pdf = await smartbillInvoicePdf(outcome.series, outcome.number)
  if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, pdf)
  console.log(`PDF: ${pdf.length} octeți${process.env.PDF_OUT ? `, salvat în ${process.env.PDF_OUT}` : ''}`)
} catch (error) {
  console.log(`EROARE: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (issuedNumber) {
    const removed = await smartbill('DELETE', '/invoice', { cif, seriesname: series, number: issuedNumber })
    if (removed.errorText) {
      console.log(`ATENȚIE: ștergerea facturii ${series} ${issuedNumber} a eșuat: ${removed.errorText}`)
    } else {
      console.log(`FACTURA ${series} ${issuedNumber} ȘTEARSĂ: ${removed.message}`)
      const after = await nextNumber()
      console.log(`seria ${series}: următorul număr ${after} (${after === Number(issuedNumber) ? 'numărul s-a eliberat' : 'ATENȚIE: diferit'})`)
      const gone = await smartbillInvoicePdf(series, issuedNumber).then(
        () => 'ATENȚIE: PDF-ul încă se descarcă',
        (e: Error) => `PDF-ul nu mai există (${e.message.replace(/^.*?: /, '')})`,
      )
      console.log(gone)
    }
  }
  if (paymentId) await payload.delete({ collection: 'payments', id: paymentId, overrideAccess: true })
  if (orderId) await payload.delete({ collection: 'orders', id: orderId, overrideAccess: true })
  console.log('comanda și plata de probă au fost șterse din baza dev')
}
process.exit()
