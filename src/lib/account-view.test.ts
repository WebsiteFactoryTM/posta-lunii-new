import { describe, expect, it } from 'vitest'

import type { Order, Payment, Shipment } from '@/payload-types'

import { count, orderView, type StripeFacts } from './account-view'
import { editionOf } from './editions'

const now = new Date('2026-12-14T10:00:00Z')
const options = { now, currentEdition: '2027-01', invoicingEnabled: true }

const order = (patch: Partial<Order> = {}): Order =>
  ({
    id: 1,
    reference: 'PL-20261001-AAAAAA',
    productLine: 'posta-lunii',
    variant: 'anual-recurent',
    paymentStatus: 'paid',
    status: 'active',
    subscriptionStatus: 'active',
    amount: 75,
    monthlyAmount: 75,
    envelopesTotal: 12,
    firstEdition: '2026-11',
    deliveryMethod: 'sameday-easybox',
    name: 'Maria Pop',
    delivery: { country: 'RO', lockerName: 'easybox Kaufland', lockerAddress: 'Str. Lunii 1, Timișoara' },
    createdAt: '2026-10-20T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z',
    ...patch,
  }) as Order

const payment = (sequence: number, patch: Partial<Payment> = {}): Payment =>
  ({
    id: 100 + sequence,
    order: 1,
    kind: sequence === 1 ? 'initial' : 'renewal',
    sequence,
    amount: 75,
    paidAt: new Date(Date.UTC(2026, 9 + sequence - 1, 20)).toISOString(),
    invoiceStatus: 'issued',
    invoice: { series: 'AS', number: String(80 + sequence).padStart(4, '0') },
    stripeKey: `in_${sequence}`,
    ...patch,
  }) as Payment

const shipment = (sequence: number, patch: Partial<Shipment> = {}): Shipment =>
  ({
    id: 200 + sequence,
    order: 1,
    sequence,
    edition: editionOf('2026-11', sequence),
    carrier: 'sameday',
    deliveryType: 'easybox',
    status: 'pending',
    key: `1:${sequence}`,
    ...patch,
  }) as Shipment

const facts = (patch: Partial<NonNullable<StripeFacts>> = {}): StripeFacts => ({
  status: 'active',
  cancelAtPeriodEnd: false,
  cancelAt: null,
  periodEnd: new Date('2027-01-20T10:00:00Z'),
  ...patch,
})

describe('abonament activ', () => {
  const view = orderView(
    order(),
    [payment(1), payment(2), payment(3)],
    [shipment(1, { status: 'delivered', awb: '1ONB001' }), shipment(2, { status: 'awb-issued', awb: '1ONB002' }), shipment(3)],
    facts(),
    options,
  )

  it('arată toate cele 12 plicuri, cu cele care urmează', () => {
    expect(view.envelopes).toHaveLength(12)
    expect(view.envelopes.map((e) => e.state).slice(0, 4)).toEqual(['delivered', 'ready', 'preparing', 'future'])
    expect(view.delivered).toBe(1)
    expect(view.next?.sequence).toBe(2)
    expect(view.next?.trackingUrl).toBe('https://sameday.ro/status-colet/?awb=1ONB002')
  })

  it('arată următoarea plată și ce poate face clientul', () => {
    expect(view.subscription?.nextPayment).toEqual({ date: new Date('2027-01-20T10:00:00Z'), amount: 75 })
    expect(view.subscription).toMatchObject({ made: 3, canCancel: true, canResume: false, canExtend: false, canUpdateCard: true })
    expect(view.canChangeDelivery).toBe(true)
    expect(view.pill).toEqual({ label: 'Activ', tone: 'ok' })
    expect(view.delivery.lines).toEqual(['easybox Kaufland', 'Str. Lunii 1, Timișoara'])
  })

  it('factura se descarcă din cont', () => {
    expect(view.payments[0]).toMatchObject({ label: 'Plata 1 din 12', invoice: { kind: 'download', href: '/cont/factura/101', label: 'Factura AS 0081' } })
  })
})

describe('aproape de final', () => {
  const eleven = Array.from({ length: 11 }, (_, i) => payment(i + 1))
  const shipped = Array.from({ length: 11 }, (_, i) => shipment(i + 1, { status: 'delivered' }))

  it('la a 11-a plată se poate prelungi', () => {
    const view = orderView(order(), eleven, shipped, facts(), options)
    expect(view.subscription).toMatchObject({ made: 11, canExtend: true, canCancel: true })
  })

  it('după a 12-a plată (oprire automată) se poate prelungi, nu anula', () => {
    const view = orderView(order({ subscriptionStatus: 'canceling' }), [...eleven, payment(12)], [...shipped, shipment(12)], facts({ cancelAtPeriodEnd: true }), options)
    expect(view.subscription).toMatchObject({ canExtend: true, canCancel: false, canResume: false, nextPayment: null })
    expect(view.pill.label).toBe('Ultima lună')
  })
})

describe('abonament anulat', () => {
  it('se poate relua până la sfârșitul perioadei', () => {
    const view = orderView(order({ subscriptionStatus: 'canceling' }), [payment(1), payment(2)], [shipment(1, { status: 'sent' }), shipment(2)], facts({ cancelAtPeriodEnd: true }), options)
    expect(view.subscription).toMatchObject({ canResume: true, canCancel: false, canExtend: false, endsOn: new Date('2027-01-20T10:00:00Z') })
    expect(view.envelopes).toHaveLength(2)
  })

  it('încheiat: fără plicuri viitoare, cu „abonament nou”', () => {
    const view = orderView(order({ subscriptionStatus: 'completed' }), [payment(1)], [shipment(1, { status: 'delivered' })], null, options)
    expect(view.envelopes).toHaveLength(1)
    expect(view.canChangeDelivery).toBe(false)
    expect(view.reorder).toEqual({ href: '/comanda?linie=posta-lunii&varianta=anual-recurent', label: 'Începe un abonament nou' })
  })
})

describe('integral, Poșta Română', () => {
  const integral = order({ variant: 'anual-integral', subscriptionStatus: null, deliveryMethod: 'posta-romana', delivery: { country: 'RO', county: 'TM', city: 'Timișoara', street: 'Str. Lunii 1', postalCode: '300001' } })
  const twelve = Array.from({ length: 12 }, (_, i) => shipment(i + 1, { carrier: 'posta-romana', deliveryType: 'home' }))

  it('edițiile trecute ale Poștei Române sunt trimise; restul programate', () => {
    const view = orderView(integral, [payment(1, { kind: 'initial', amount: 660 })], twelve, null, options)
    expect(view.envelopes.map((e) => e.state).slice(0, 4)).toEqual(['sent', 'sent', 'preparing', 'scheduled'])
    expect(view.subscription).toBeNull()
    expect(view.canChangeDelivery).toBe(true)
    expect(view.payments[0].label).toBe('Plata integrală')
    expect(view.delivery.lines).toEqual(['Str. Lunii 1', '300001 Timișoara', 'Timiș'])
    expect(view.reorder).toBeNull()
  })
})

describe('facturile', () => {
  const view = (p: Partial<Payment>, enabled = true) => orderView(order({ variant: 'lunar' }), [payment(1, p)], [shipment(1)], null, { ...options, invoicingEnabled: enabled }).payments[0].invoice

  it('simulată, în așteptare, la cerere, fără factură', () => {
    expect(view({ invoice: { series: 'AS', number: 'SIM-1', dryRun: true } })).toEqual({ kind: 'simulated', label: 'Factura AS SIM-1 (simulare)' })
    expect(view({ invoiceStatus: 'none', paidAt: now.toISOString() })).toEqual({ kind: 'pending', label: 'Factura vine pe email' })
    expect(view({ invoiceStatus: 'none', paidAt: now.toISOString() }, false).kind).toBe('request')
    expect(view({ invoiceStatus: 'skipped', amount: 0 }).label).toBe('Fără factură (0 lei)')
  })
})

describe('numerele în română', () => {
  it('„de” de la 20 în sus', () => {
    expect(count(1, 'plicuri')).toBe('1 plicuri')
    expect(count(12, 'plicuri')).toBe('12 plicuri')
    expect(count(19, 'luni')).toBe('19 luni')
    expect(count(20, 'luni')).toBe('20 de luni')
    expect(count(24, 'plicuri')).toBe('24 de plicuri')
    expect(count(101, 'plicuri')).toBe('101 plicuri')
    expect(count(120, 'plicuri')).toBe('120 de plicuri')
  })
})
