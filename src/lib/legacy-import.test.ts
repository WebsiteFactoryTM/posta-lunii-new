import { describe, expect, it } from 'vitest'

import {
  defaultLastSent,
  importedEnvelopeStatus,
  legacyPurchases,
  paidEnvelopes,
  paymentOfEnvelope,
  refundedFully,
  type ExportInvoice,
  type ExportSession,
  type ExportSubscription,
  type StripeExport,
} from './legacy-import'

const PL_LUNAR = 'prod_VNsQRMyLroew8Y'
const PL_RECURENT = 'prod_VNsRR73qWtewOC'
const PS_RECURENT = 'prod_VX1ov1V3GCR9kJ'
const OTHER = 'prod_handmade'

const day = (iso: string) => Date.parse(`${iso}T10:00:00Z`) / 1000

const session = (id: string, product: string, extra: Partial<ExportSession> = {}): ExportSession => ({
  id,
  mode: 'payment',
  created: day('2026-10-20'),
  livemode: true,
  amount_total: 6000,
  currency: 'ron',
  customer: null,
  payment_intent: `pi_${id}`,
  customer_details: { email: `${id}@example.com`, name: 'Ana Pop', phone: '0700000000', address: { line1: 'Str. A 1', city: 'Cluj-Napoca', country: 'RO' } },
  line_items: { data: [{ price: { product, unit_amount: 6000 }, quantity: 1 }] },
  ...extra,
})

const subscription = (id: string, product: string, extra: Partial<ExportSubscription> = {}): ExportSubscription => ({
  id,
  status: 'active',
  created: day('2026-10-20'),
  start_date: day('2026-10-20'),
  customer: `cus_${id}`,
  livemode: true,
  items: { data: [{ price: { product, unit_amount: 5500 } }] },
  ...extra,
})

const invoice = (id: string, sub: string, date: string, reason: string): ExportInvoice => ({
  id,
  billing_reason: reason,
  amount_paid: 5500,
  currency: 'ron',
  created: day(date),
  livemode: true,
  parent: { subscription_details: { subscription: sub } },
  status_transitions: { paid_at: day(date) },
})

const empty: StripeExport = { sessions: [], subscriptions: [], invoices: [], invoicePayments: [], refunds: [], customers: [] }

describe('legacyPurchases', () => {
  it('păstrează doar produsele Poștei Lunii / Poștei Secrete și sesiunile live', () => {
    const purchases = legacyPurchases({
      ...empty,
      sessions: [session('a', PL_LUNAR), session('b', OTHER), session('c', PL_LUNAR, { livemode: false })],
    })
    expect(purchases.map((p) => p.sessionId)).toEqual(['a'])
    expect(purchases[0]).toMatchObject({ line: 'posta-lunii', variant: 'lunar', email: 'a@example.com' })
    expect(purchases[0].payments).toEqual([expect.objectContaining({ key: 'pi_a', sequence: 1, kind: 'initial', amount: 60, refunded: 0 })])
  })

  it('abonamentul: o plată pe factură plătită, în ordine, cu plata din spate și rambursarea', () => {
    const purchases = legacyPurchases({
      ...empty,
      sessions: [session('s', PS_RECURENT, { mode: 'subscription', subscription: 'sub_1', invoice: 'in_1', payment_intent: null })],
      subscriptions: [subscription('sub_1', PS_RECURENT)],
      invoices: [invoice('in_2', 'sub_1', '2026-11-20', 'subscription_cycle'), invoice('in_1', 'sub_1', '2026-10-20', 'subscription_create'), invoice('in_x', 'sub_other', '2026-11-01', 'subscription_create')],
      invoicePayments: [{ invoice: 'in_2', status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_2' } }],
      refunds: [{ id: 're_1', amount: 5500, status: 'succeeded', created: day('2026-11-21'), payment_intent: 'pi_2' }],
    })
    expect(purchases).toHaveLength(1)
    expect(purchases[0]).toMatchObject({ line: 'posta-secreta', variant: 'anual-recurent' })
    expect(purchases[0].payments.map((p) => [p.key, p.sequence, p.kind, p.paymentIntentId, p.refunded])).toEqual([
      ['in_1', 1, 'initial', null, 0],
      ['in_2', 2, 'renewal', 'pi_2', 55],
    ])
  })

  it('abonamentul creat manual în Stripe (fără sesiune) ia datele de pe client', () => {
    const purchases = legacyPurchases({
      ...empty,
      subscriptions: [subscription('sub_m', PL_RECURENT, { start_date: day('2026-11-20') })],
      invoices: [invoice('in_m', 'sub_m', '2026-11-20', 'subscription_create')],
      customers: [{ id: 'cus_sub_m', email: 'm@example.com', name: 'Maria', shipping: { name: 'Maria I.', address: { line1: 'Str. B 2', city: 'Iași', country: 'RO' } } }],
    })
    expect(purchases).toHaveLength(1)
    expect(purchases[0]).toMatchObject({ sessionId: null, email: 'm@example.com', shippingName: 'Maria I.', address: { city: 'Iași' } })
    expect(purchases[0].payments).toHaveLength(1)
  })

  it('rambursările parțiale se adună; cele eșuate nu contează', () => {
    const [purchase] = legacyPurchases({
      ...empty,
      sessions: [session('r', PL_LUNAR)],
      refunds: [
        { id: 're_a', amount: 2000, status: 'succeeded', created: day('2026-10-21'), payment_intent: 'pi_r' },
        { id: 're_b', amount: 4000, status: 'succeeded', created: day('2026-10-22'), payment_intent: 'pi_r' },
        { id: 're_c', amount: 6000, status: 'failed', created: day('2026-10-23'), payment_intent: 'pi_r' },
      ],
    })
    expect(purchase.payments[0].refunded).toBe(60)
    expect(refundedFully(purchase.payments[0])).toBe(true)
  })
})

describe('plicurile importate', () => {
  it('câte plicuri sunt plătite', () => {
    expect(paidEnvelopes('lunar', 1)).toEqual([1])
    expect(paidEnvelopes('anual-integral', 1)).toHaveLength(12)
    expect(paidEnvelopes('anual-recurent', 3)).toEqual([1, 2, 3])
    expect(paidEnvelopes('anual-recurent', 14, 12)).toHaveLength(12)
  })

  it('plata fiecărui plic', () => {
    const payments = [1, 2].map((sequence) => ({ sequence }) as never)
    expect(paymentOfEnvelope({ variant: 'anual-recurent', payments }, 2)).toBe(payments[1])
    expect(paymentOfEnvelope({ variant: 'anual-integral', payments }, 7)).toBe(payments[0])
  })

  it('trimis până la ultima ediție trimisă, apoi de trimis; rambursat = anulat', () => {
    expect(defaultLastSent('2027-01')).toBe('2026-12')
    expect(importedEnvelopeStatus('2026-12', '2026-12', false)).toBe('sent')
    expect(importedEnvelopeStatus('2027-01', '2026-12', false)).toBe('pending')
    expect(importedEnvelopeStatus('2026-11', '2026-12', true)).toBe('canceled')
  })
})
