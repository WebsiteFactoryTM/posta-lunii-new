import { describe, expect, it } from 'vitest'

import { buildInvoiceBody, invoiceAddress, invoiceBodyTotal, invoiceCity, invoiceIssueDate, invoicePlan, parseLegacyAddress } from './invoice-body'

const ctx = { cif: '123', series: 'AS', issueDate: '2026-12-13' }
const home = { country: 'RO', county: 'TM', city: 'Timișoara', street: 'Str. Bega 47', details: 'ap. 2', postalCode: '300001' }

describe('invoicePlan', () => {
  it('un plic, Poșta Română: o singură linie, ca facturile de azi', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'lunar', deliveryMethod: 'posta-romana' }, { amount: 60, kind: 'initial' })
    expect(plan).toEqual({ kind: 'invoice', lines: [{ name: 'Poșta Lunii - un plic', code: 'PL-PLIC', quantity: 1, price: 60 }], discount: 0, discountName: 'Reducere', total: 60 })
  })

  it('abonament cu easybox și prima lună gratuită: plan + transport − reducere = 15', () => {
    const plan = invoicePlan({ productLine: 'posta-secreta', variant: 'anual-recurent', deliveryMethod: 'sameday-easybox', couponCode: 'GRATIS' }, { amount: 15, kind: 'initial' })
    expect(plan.kind).toBe('invoice')
    if (plan.kind !== 'invoice') return
    expect(plan.lines.map((l) => l.name)).toEqual(['Poșta Secretă - abonament', 'Transport Sameday'])
    expect(plan.lines[1]).toMatchObject({ code: 'TRANSPORT-SAMEDAY', price: 15 })
    expect(plan.discount).toBe(55)
    expect(plan.discountName).toBe('Reducere GRATIS')
  })

  it('integral cu Sameday: transportul de 12 plicuri pe prima plată', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'anual-integral', deliveryMethod: 'sameday-home' }, { amount: 900, kind: 'initial' })
    expect(plan.kind === 'invoice' && plan.lines[1]).toEqual({ name: 'Transport Sameday', code: 'TRANSPORT-SAMEDAY', quantity: 12, price: 20 })
  })

  it('plata lunară cu transport internațional: 55 + 15', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'anual-recurent', deliveryMethod: 'posta-international' }, { amount: 70, kind: 'renewal' })
    expect(plan.kind === 'invoice' && plan.discount).toBe(0)
  })

  it('easybox comandat la 20 lei (înainte de 15): plata lunară se facturează cu prețul comenzii', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'anual-recurent', deliveryMethod: 'sameday-easybox', planAmount: 55, shippingAmount: 20 }, { amount: 75, kind: 'renewal' })
    expect(plan.kind === 'invoice' && plan.discount).toBe(0)
    expect(plan.kind === 'invoice' && plan.lines[1]).toEqual({ name: 'Transport Sameday', code: 'TRANSPORT-SAMEDAY', quantity: 1, price: 20 })
  })

  it('prețurile vin din comandă (ce s-a cerut în Stripe), nu din constantele de azi', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'anual-recurent', deliveryMethod: 'sameday-home', planAmount: 50, shippingAmount: 18 }, { amount: 68, kind: 'renewal' })
    expect(plan.kind === 'invoice' && plan.lines).toEqual([
      { name: 'Poșta Lunii - abonament', code: 'PL-ABONAMENT', quantity: 1, price: 50 },
      { name: 'Transport Sameday', code: 'TRANSPORT-SAMEDAY', quantity: 1, price: 18 },
    ])
    const integral = invoicePlan({ variant: 'anual-integral', deliveryMethod: 'posta-international', planAmount: 660, shippingAmount: 180, envelopesTotal: 12 }, { amount: 840, kind: 'initial' })
    expect(integral.kind === 'invoice' && integral.lines[1]).toEqual({ name: 'Transport internațional', code: 'TRANSPORT-INT', quantity: 12, price: 15 })
  })

  it('0 lei: fără factură; sumă prea mare: eroare', () => {
    expect(invoicePlan({ variant: 'anual-recurent' }, { amount: 0, kind: 'initial' }).kind).toBe('skip')
    expect(invoicePlan({ variant: 'lunar', deliveryMethod: 'posta-romana' }, { amount: 75, kind: 'initial' }).kind).toBe('error')
  })
})

describe('buildInvoiceBody', () => {
  it('totalul facturii = suma încasată, cu reducerea pe toate liniile', () => {
    const plan = invoicePlan({ productLine: 'posta-lunii', variant: 'anual-integral', deliveryMethod: 'sameday-home', couponCode: 'ZECE' }, { amount: 810, kind: 'initial' })
    if (plan.kind !== 'invoice') throw new Error('plan')
    const body = buildInvoiceBody({ name: 'Ana Pop', email: 'ana@example.com', deliveryMethod: 'sameday-home', delivery: home }, plan, ctx)
    expect(invoiceBodyTotal(body)).toBe(810)
    expect(body.products.at(-1)).toMatchObject({ isDiscount: true, numberOfItems: 2, discountType: 1, discountValue: -90 })
    // „Folosește cod produs” e activ în contul SmartBill: fiecare produs are cod.
    expect(body.products.slice(0, 2).map((p) => ('code' in p ? p.code : null))).toEqual(['PL-12LUNI', 'TRANSPORT-SAMEDAY'])
    expect(body.payment).toEqual({ value: 810, type: 'Card online', isCash: false })
    expect(body.client).toMatchObject({ name: 'Ana Pop', address: 'Str. Bega 47, ap. 2', city: 'Timișoara', county: 'Timis', country: 'Romania', isTaxPayer: false })
    expect(body).toMatchObject({ seriesName: 'AS', sendEmail: false, useStock: false, isDraft: false })
  })

  it('adresa: easybox, internațional, comandă veche cu adresa ca text', () => {
    expect(invoiceAddress({ deliveryMethod: 'sameday-easybox', delivery: { country: 'RO', county: 'CJ', city: 'Cluj-Napoca', lockerName: 'easybox Lidl', lockerAddress: 'Str. X 1' } })).toEqual({
      address: 'easybox Lidl, Str. X 1',
      city: 'Cluj-Napoca',
      county: 'Cluj',
      country: 'Romania',
    })
    expect(invoiceAddress({ deliveryMethod: 'posta-international', delivery: { country: 'DE', city: 'Berlin', street: 'Hauptstr. 1' } }).country).toBe('Germania')
    expect(invoiceAddress({ deliveryMethod: 'posta-romana', delivery: { country: 'RO', county: 'Brașov', city: 'Victoria' }, shippingAddress: 'Ana Pop\nNegoiul, bloc 5\nap. 3\n505700 Victoria' }).address).toBe('Negoiul, bloc 5, ap. 3')
    // Comandă veche, fără câmpuri structurate: localitatea și județul din text.
    expect(invoiceAddress({ deliveryMethod: 'posta-romana', delivery: {}, shippingAddress: 'Ana Pop\nNegoiul, bloc 5\n505700 Victoria\nBrașov\nRomânia' })).toEqual({
      address: 'Negoiul, bloc 5',
      city: 'Victoria',
      county: 'Brasov',
      country: 'Romania',
    })
    expect(invoiceAddress({ deliveryMethod: 'posta-romana', delivery: {}, shippingAddress: 'Ion\nStr. A 1, sector 4\n040001 Bucuresti\nBucuresti\nRomânia' }).city).toBe('Sector 4')
    expect(parseLegacyAddress('Ion\nStr. A 1\nfără cod')).toEqual({ address: 'Str. A 1, fără cod', city: '', county: '' })
  })

  it('București: localitatea e „Sector N” (cerința e-Factura)', () => {
    expect(invoiceAddress({ deliveryMethod: 'sameday-home', delivery: { country: 'RO', county: 'B', city: 'Sectorul 3', street: 'Str. Y 2' } })).toMatchObject({ city: 'Sector 3', county: 'Bucuresti' })
    expect(invoiceCity('B', 'Bucuresti', 'Str. Z 4, sector 6')).toBe('Sector 6')
    expect(invoiceCity('B', 'Bucuresti', 'Str. Z 4')).toBe('Bucuresti')
    expect(invoiceCity('CJ', 'Sectorul 2')).toBe('Sectorul 2')
  })

  it('data facturii e ziua din România', () => {
    expect(invoiceIssueDate(new Date('2026-12-13T22:30:00Z'))).toBe('2026-12-14')
  })
})
