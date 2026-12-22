import { describe, expect, it } from 'vitest'

import { deliveryMethodsFor, discountLabel, isMethodAllowed, priceOrder, shippingLabel } from './pricing'

describe('priceOrder', () => {
  it('Poșta Română în România: doar planul', () => {
    const price = priceOrder({ line: 'posta-lunii', variant: 'lunar', method: 'posta-romana' })
    expect(price.dueNow).toBe(60)
    expect(price.shippingAmount).toBe(0)
    expect(price.lines.map((l) => l.kind)).toEqual(['plan'])
    expect(price.envelopes).toBe(1)
  })

  it('Sameday la adresă, abonament: 20 lei în fiecare lună', () => {
    const price = priceOrder({ line: 'posta-lunii', variant: 'anual-recurent', method: 'sameday-home' })
    expect(price.recurring).toBe(true)
    expect(price.dueNow).toBe(75)
    expect(price.monthlyAfter).toBe(75)
    expect(price.envelopes).toBe(12)
  })

  it('Sameday la easybox: 15 lei pe plic', () => {
    expect(priceOrder({ line: 'posta-lunii', variant: 'lunar', method: 'sameday-easybox' }).dueNow).toBe(75)
    const monthly = priceOrder({ line: 'posta-lunii', variant: 'anual-recurent', method: 'sameday-easybox' })
    expect(monthly.dueNow).toBe(70)
    expect(monthly.monthlyAfter).toBe(70)
    const integral = priceOrder({ line: 'posta-secreta', variant: 'anual-integral', method: 'sameday-easybox' })
    expect(integral.lines.find((l) => l.kind === 'shipping')).toMatchObject({ unitAmount: 15, quantity: 12 })
    expect(integral.shippingAmount).toBe(180)
    expect(integral.dueNow).toBe(840)
  })

  it('Sameday la adresă, integral: 240 lei = 20 × 12', () => {
    const price = priceOrder({ line: 'posta-secreta', variant: 'anual-integral', method: 'sameday-home' })
    const shipping = price.lines.find((l) => l.kind === 'shipping')!
    expect(shipping.unitAmount).toBe(20)
    expect(shipping.quantity).toBe(12)
    expect(price.shippingAmount).toBe(240)
    expect(price.dueNow).toBe(900)
    expect(price.monthlyAfter).toBeNull()
  })

  it('internațional: 15 lei pe plic', () => {
    expect(priceOrder({ line: 'posta-lunii', variant: 'lunar', method: 'posta-international' }).dueNow).toBe(75)
    expect(priceOrder({ line: 'posta-lunii', variant: 'anual-recurent', method: 'posta-international' }).dueNow).toBe(70)
    expect(priceOrder({ line: 'posta-lunii', variant: 'anual-integral', method: 'posta-international' }).shippingAmount).toBe(180)
  })

  it('cuponul reduce doar planul', () => {
    const percent = priceOrder({
      line: 'posta-lunii',
      variant: 'anual-integral',
      method: 'sameday-home',
      discount: { code: 'LUNA10', percentOff: 10 },
    })
    expect(percent.discountAmount).toBe(66)
    expect(percent.dueNow).toBe(660 - 66 + 240)

    const tooBig = priceOrder({
      line: 'posta-lunii',
      variant: 'lunar',
      method: 'sameday-home',
      discount: { code: 'MARE', amountOff: 500 },
    })
    expect(tooBig.discountAmount).toBe(60)
    expect(tooBig.dueNow).toBe(20)
  })

  it('reducerea la abonament nu schimbă plățile lunare următoare', () => {
    const price = priceOrder({
      line: 'posta-lunii',
      variant: 'anual-recurent',
      method: 'posta-romana',
      discount: { code: 'PRIMA', amountOff: 55 },
    })
    expect(price.dueNow).toBe(0)
    expect(price.monthlyAfter).toBe(55)
  })

  it('prima lună gratuită: transportul Sameday se plătește, dacă nu e inclus', () => {
    const free = { code: 'GRATIS', percentOff: 100, duration: 'once' as const }
    const price = priceOrder({ line: 'posta-lunii', variant: 'anual-recurent', method: 'sameday-easybox', discount: free })
    expect(price.discountAmount).toBe(55)
    expect(price.dueNow).toBe(15)
    expect(price.shippingDue).toBe(15)
    expect(price.monthlyAfter).toBe(70)

    const withShipping = priceOrder({ line: 'posta-lunii', variant: 'anual-recurent', method: 'sameday-easybox', discount: { ...free, includeShipping: true } })
    expect(withShipping.discountAmount).toBe(70)
    expect(withShipping.dueNow).toBe(0)
    expect(withShipping.shippingDue).toBe(0)
    expect(withShipping.monthlyAfter).toBe(70)
    expect(discountLabel(free, 'anual-recurent')).toBe('prima lună gratuită')
    expect(discountLabel({ ...free, includeShipping: true }, 'anual-recurent')).toBe('prima lună gratuită, inclusiv transportul')
  })

  it('reducerea cu transport inclus se împarte proporțional (pentru Meta)', () => {
    const price = priceOrder({
      line: 'posta-lunii',
      variant: 'anual-integral',
      method: 'sameday-home',
      discount: { code: 'ZECE', percentOff: 10, includeShipping: true },
    })
    expect(price.discountAmount).toBe(90)
    expect(price.dueNow).toBe(810)
    expect(price.shippingDue).toBe(216)
    expect(price.dueNow - price.shippingDue).toBe(594)

    const forever = priceOrder({
      line: 'posta-secreta',
      variant: 'anual-recurent',
      method: 'posta-international',
      discount: { code: 'MEREU', amountOff: 10, duration: 'forever', includeShipping: true },
    })
    expect(forever.dueNow).toBe(60)
    expect(forever.monthlyAfter).toBe(60)
    expect(discountLabel({ code: 'MEREU', amountOff: 10, duration: 'forever' }, 'anual-recurent')).toBe('−10 lei la fiecare plată')
  })
})

describe('metode de livrare', () => {
  it('Sameday doar în România, internațional doar în afara ei', () => {
    expect(deliveryMethodsFor('RO')).toEqual(['posta-romana', 'sameday-home', 'sameday-easybox'])
    expect(deliveryMethodsFor('DE')).toEqual(['posta-international'])
    expect(isMethodAllowed('sameday-home', 'US')).toBe(false)
    expect(isMethodAllowed('posta-international', 'RO')).toBe(false)
  })

  it('etichetele de transport', () => {
    expect(shippingLabel('anual-integral', 'sameday-easybox')).toBe('180 lei (15 lei × 12 luni)')
    expect(shippingLabel('anual-integral', 'sameday-home')).toBe('240 lei (20 lei × 12 luni)')
    expect(shippingLabel('lunar', 'sameday-easybox')).toBe('15 lei')
    expect(shippingLabel('anual-recurent', 'sameday-home')).toBe('20 lei / lună')
    expect(shippingLabel('lunar', 'posta-romana')).toBe('Gratuit')
  })
})
