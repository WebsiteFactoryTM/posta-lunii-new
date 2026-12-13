/**
 * Factura SmartBill a unei plăți, ca funcție pură (F3-1). Folosită la emitere,
 * în simulare și în teste.
 *
 * Arată ca facturile emise azi de integrarea SmartBill–Stripe (verificat pe
 * AS 0060–0073): denumirea produsului din Stripe („Poșta Lunii - abonament”),
 * U.M. „buc”, fără TVA (firma e neplătitoare), fără mențiuni.
 *
 * Liniile: planul + transportul (dacă există) + reducerea, ca diferență până la
 * suma încasată. Totalul facturii este **exact** suma plătită în Stripe; dacă
 * suma e mai mare decât prețul, nu se emite (ceva nu se potrivește).
 */
import type { Order, Payment } from '@/payload-types'

import type { ProductLine, VariantKey } from './checkout'
import { countryName } from './countries'
import { PLAN_PRICE, SHIPPING_FEE, type DeliveryMethod } from './pricing'
import { findCounty } from './ro-counties'

/** Denumirile produselor din Stripe, la fel ca pe facturile de azi. */
export const INVOICE_PRODUCT_NAMES: Record<ProductLine, Record<VariantKey, string>> = {
  'posta-lunii': { lunar: 'Poșta Lunii - un plic', 'anual-recurent': 'Poșta Lunii - abonament', 'anual-integral': 'Poșta Lunii - abonament 12 luni' },
  'posta-secreta': { lunar: 'Poșta Secretă - un plic', 'anual-recurent': 'Poșta Secretă - abonament', 'anual-integral': 'Poșta Secretă - abonament 12 luni' },
}

const shippingProductName = (method: DeliveryMethod) => (method === 'posta-international' ? 'Transport internațional' : 'Transport Sameday')

/**
 * Codurile liniilor: contul SmartBill are „Folosește cod produs” activ, deci
 * fiecare produs trebuie trimis cu `code` (altfel: „Produsul … nu are codul
 * specificat”, aflat la F3-6). Codul nu apare pe PDF; cu `saveToDb: false`
 * nu intră în nomenclator. Stabile: rapoartele SmartBill pe produs le grupează.
 */
export const INVOICE_PRODUCT_CODES: Record<ProductLine, Record<VariantKey, string>> = {
  'posta-lunii': { lunar: 'PL-PLIC', 'anual-recurent': 'PL-ABONAMENT', 'anual-integral': 'PL-12LUNI' },
  'posta-secreta': { lunar: 'PS-PLIC', 'anual-recurent': 'PS-ABONAMENT', 'anual-integral': 'PS-12LUNI' },
}
const shippingProductCode = (method: DeliveryMethod) => (method === 'posta-international' ? 'TRANSPORT-INT' : 'TRANSPORT-SAMEDAY')

/** Persoană fizică: SmartBill cere un cod; facturile de azi au CIF gol, API-ul acceptă CNP-ul de umplutură. */
export const PLACEHOLDER_CNP = '0000000000000'

const TAX = { isTaxIncluded: true, taxName: 'Neplatitor', taxPercentage: 0 } as const
const round = (value: number) => Math.round(value * 100) / 100

export type InvoiceLine = { name: string; code: string; quantity: number; price: number }

export type InvoicePlan =
  | { kind: 'skip'; reason: string }
  | { kind: 'error'; reason: string }
  | { kind: 'invoice'; lines: InvoiceLine[]; discount: number; discountName: string; total: number }

/**
 * Ce se facturează pentru plata dată. Prețurile vin din comandă (cât s-a cerut
 * în Stripe la comandă: `planAmount`, `shippingAmount`); constantele din
 * `pricing.ts` sunt doar rezerva pentru comenzile fără ele.
 */
export function invoicePlan(
  order: Pick<Order, 'productLine' | 'variant' | 'deliveryMethod' | 'couponCode' | 'planAmount' | 'shippingAmount' | 'envelopesTotal'>,
  payment: Pick<Payment, 'amount' | 'kind'>,
): InvoicePlan {
  if (!(payment.amount > 0)) return { kind: 'skip', reason: 'Plată de 0 lei: nu se emite factură.' }
  if (!order.variant) return { kind: 'error', reason: 'Comanda nu are varianta; factura nu poate fi construită.' }

  const line = order.productLine ?? 'posta-lunii'
  const variant = order.variant
  const method = order.deliveryMethod ?? 'posta-romana'
  const planPrice = order.planAmount && order.planAmount > 0 ? order.planAmount : PLAN_PRICE[variant]
  const lines: InvoiceLine[] = [{ name: INVOICE_PRODUCT_NAMES[line][variant], code: INVOICE_PRODUCT_CODES[line][variant], quantity: 1, price: planPrice }]
  // La integral, transportul tuturor plicurilor e pe prima (și singura) plată.
  const quantity = variant === 'anual-integral' && payment.kind === 'initial' ? order.envelopesTotal || 12 : 1
  const fee = order.shippingAmount != null && order.shippingAmount >= 0 ? round(order.shippingAmount / (variant === 'anual-integral' ? order.envelopesTotal || 12 : 1)) : SHIPPING_FEE[method]
  if (fee > 0) lines.push({ name: shippingProductName(method), code: shippingProductCode(method), quantity, price: fee })

  const gross = round(lines.reduce((sum, l) => sum + l.price * l.quantity, 0))
  const discount = round(gross - payment.amount)
  if (discount < 0) return { kind: 'error', reason: `Suma încasată (${payment.amount} lei) e mai mare decât prețul comenzii (${gross} lei); verifică plata înainte de factură.` }

  return { kind: 'invoice', lines, discount, discountName: order.couponCode ? `Reducere ${order.couponCode}` : 'Reducere', total: payment.amount }
}

const ascii = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

/**
 * Localitatea de pe factură. La București, e-Factura cere „Sector 1”…„Sector 6”
 * (altfel SPV respinge factura); checkout-ul salvează „Sectorul N”, comenzile
 * vechi au sectorul doar în textul adresei.
 */
export function invoiceCity(countyCode: string | null, city: string, ...texts: Array<string | null | undefined>): string {
  if (countyCode !== 'B') return city
  for (const text of [city, ...texts]) {
    const sector = text?.match(/sector(?:ul)?\s*([1-6])\b/i)?.[1]
    if (sector) return `Sector ${sector}`
  }
  return city
}

/** Adresa de pe factură: cea de livrare; la easybox, adresa easybox-ului (singura pe care o avem). */
export function invoiceAddress(order: Pick<Order, 'deliveryMethod' | 'delivery' | 'shippingAddress'>): { address: string; city: string; county: string; country: string } {
  const d = order.delivery ?? {}
  const code = d.country || 'RO'
  const country = code === 'RO' ? 'Romania' : countryName(code)
  const roCounty = code === 'RO' ? findCounty(d.county) : null
  // Fără diacritice, ca pe facturile de azi („Brasov”, „Valcea”).
  const county = roCounty ? ascii(roCounty.name) : (d.county ?? '')
  let address: string
  let cityText = d.city ?? ''
  let countyText = county
  if (order.deliveryMethod === 'sameday-easybox') {
    address = [d.lockerName, d.lockerAddress].filter(Boolean).join(', ')
  } else {
    address = [d.street, d.details].filter(Boolean).join(', ')
    // Comenzile vechi (Payment Links) au doar adresa ca text, din Stripe.
    if (!address && order.shippingAddress) {
      const legacy = parseLegacyAddress(order.shippingAddress)
      address = legacy.address
      cityText ||= legacy.city
      if (!countyText && legacy.county) {
        const found = findCounty(legacy.county)
        countyText = found ? ascii(found.name) : legacy.county
      }
    }
  }
  const countyCode = roCounty?.code ?? (code === 'RO' ? (findCounty(countyText)?.code ?? null) : null)
  const city = invoiceCity(countyCode, cityText, address, order.shippingAddress)
  return { address, city, county: countyText, country }
}

/**
 * Adresa unei comenzi vechi, din textul salvat de webhook (`formatAddress`):
 * numele, rândurile străzii, „cod poștal + localitate”, județul, țara.
 */
export function parseLegacyAddress(text: string): { address: string; city: string; county: string } {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const rest = lines.slice(1)
  const cityIndex = rest.findIndex((l) => /^\d{6}\s+\S/.test(l))
  if (cityIndex < 0) return { address: rest.slice(0, 2).join(', '), city: '', county: '' }
  const city = rest[cityIndex].replace(/^\d{6}\s+/, '')
  const after = rest[cityIndex + 1] ?? ''
  const county = /^(rom[aâ]nia|romania|ro)$/i.test(after) ? '' : after
  return { address: rest.slice(0, cityIndex).join(', '), city, county }
}

/** Data facturii: ziua emiterii, în ora României. */
export const invoiceIssueDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(now)

export type InvoiceContext = { cif: string; series: string; issueDate: string; draft?: boolean }

/** Corpul pentru `POST /invoice/v2`. */
export function buildInvoiceBody(
  order: Pick<Order, 'name' | 'email' | 'deliveryMethod' | 'delivery' | 'shippingAddress'>,
  plan: Extract<InvoicePlan, { kind: 'invoice' }>,
  context: InvoiceContext,
) {
  const place = invoiceAddress(order)
  const products = plan.lines.map((l) => ({
    name: l.name,
    code: l.code,
    isDiscount: false,
    measuringUnitName: 'buc',
    currency: 'RON',
    quantity: l.quantity,
    price: l.price,
    ...TAX,
    saveToDb: false,
  }))
  const discount = plan.discount > 0
    ? [
        {
          name: plan.discountName,
          isDiscount: true,
          // Reducerea (valorică) se aplică pe toate liniile de dinaintea ei.
          numberOfItems: plan.lines.length,
          measuringUnitName: 'buc',
          currency: 'RON',
          ...TAX,
          discountType: 1,
          discountValue: -plan.discount,
          saveToDb: false,
        },
      ]
    : []

  return {
    companyVatCode: context.cif,
    client: {
      name: order.name?.trim() || order.email || 'Client',
      vatCode: PLACEHOLDER_CNP,
      isTaxPayer: false,
      address: place.address,
      city: place.city,
      county: place.county,
      country: place.country,
      email: order.email ?? '',
      saveToDb: false,
    },
    isDraft: Boolean(context.draft),
    issueDate: context.issueDate,
    seriesName: context.series,
    currency: 'RON',
    language: 'RO',
    precision: 2,
    useStock: false,
    sendEmail: false,
    products: [...products, ...discount],
    // Încasată deja prin Stripe; și facturile de azi apar încasate integral în SmartBill.
    payment: { value: plan.total, type: 'Card online', isCash: false },
  }
}

export type InvoiceBody = ReturnType<typeof buildInvoiceBody>

/** Totalul facturii, așa cum îl calculează SmartBill din linii (pentru verificarea „total = suma încasată”). */
export const invoiceBodyTotal = (body: InvoiceBody) =>
  round(body.products.reduce((sum, p) => sum + ('discountValue' in p ? p.discountValue : p.price * p.quantity), 0))
