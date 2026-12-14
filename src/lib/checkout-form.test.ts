import { describe, expect, it } from 'vitest'

import { EMPTY_CHECKOUT, firstError, parseCheckoutForm, phoneProblem, validateCheckout, type CheckoutInput } from './checkout-form'

const valid: CheckoutInput = {
  ...EMPTY_CHECKOUT,
  line: 'posta-lunii',
  variant: 'anual-recurent',
  method: 'posta-romana',
  name: 'Ana Pop',
  email: 'ana@example.com',
  phone: '0722 123 456',
  county: 'TM',
  city: 'Timișoara',
  street: 'Str. Paris 2',
  postalCode: '300003',
  terms: true,
}

describe('validateCheckout', () => {
  it('acceptă o comandă completă cu Poșta Română', () => {
    expect(validateCheckout(valid)).toEqual({})
  })

  it('la easybox cere doar easybox-ul, nu adresa', () => {
    const input = { ...valid, method: 'sameday-easybox' as const, county: '', city: '', street: '', postalCode: '' }
    expect(validateCheckout(input)).toEqual({ lockerId: 'Alege easybox-ul din care vrei să ridici plicul.' })
    expect(validateCheckout({ ...input, lockerId: 2 })).toEqual({})
  })

  it('la București localitatea e sectorul', () => {
    expect(validateCheckout({ ...valid, county: 'B', city: 'Bucuresti', postalCode: '040012' }).city).toBe('Alege sectorul.')
    expect(validateCheckout({ ...valid, county: 'B', city: 'Sectorul 4', postalCode: '040012' })).toEqual({})
  })

  it('în afara României: doar Poșta Română internațional, fără județ', () => {
    const abroad = { ...valid, country: 'DE', county: '', phone: '+49 30 1234567', postalCode: '10115', city: 'Berlin' }
    expect(validateCheckout(abroad).method).toBeDefined()
    expect(validateCheckout({ ...abroad, method: 'posta-international' })).toEqual({})
    expect(validateCheckout({ ...abroad, country: 'RU', method: 'posta-international' }).country).toBeDefined()
  })

  it('primul câmp greșit, în ordinea de pe ecran', () => {
    const errors = validateCheckout({ ...valid, email: 'x', terms: false, postalCode: '12' })
    expect(firstError(errors)).toBe('email')
  })
})

describe('phoneProblem', () => {
  it('numere românești', () => {
    expect(phoneProblem('0722123456', 'RO')).toBeNull()
    expect(phoneProblem('+40 722 123 456', 'RO')).toBeNull()
    expect(phoneProblem('0256 123 456', 'RO')).toBeNull()
    expect(phoneProblem('072212345', 'RO')).not.toBeNull()
  })
  it('numere din alte țări', () => {
    expect(phoneProblem('+1 416 555 0100', 'CA')).toBeNull()
    expect(phoneProblem('12', 'CA')).not.toBeNull()
    // Un număr din SUA care începe cu 40 nu e tratat ca românesc.
    expect(phoneProblem('+1 408 555 0100', 'US')).toBeNull()
    // Un client din România cu număr străin, și unul din străinătate cu număr românesc.
    expect(phoneProblem('+44 20 7946 0958', 'RO')).toBeNull()
    expect(phoneProblem('0040 722 123 456', 'DE')).toBeNull()
    expect(phoneProblem('+40 72212345', 'DE')).not.toBeNull()
    // Fără prefix, în afara României: cerem prefixul.
    expect(phoneProblem('0151 2345678', 'DE')).toMatch(/prefixul/)
  })
})

describe('parseCheckoutForm', () => {
  it('curăță și normalizează', () => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ line: 'posta-secreta', variant: 'xx', country: 'ro', method: 'sameday-home', email: ' Ana@Example.COM ', lockerId: 'abc', coupon: ' vara10 ', terms: 'on' })) form.set(k, v)
    const input = parseCheckoutForm(form)
    expect(input).toMatchObject({ line: 'posta-secreta', variant: 'lunar', country: 'RO', method: 'sameday-home', email: 'ana@example.com', lockerId: null, coupon: 'VARA10', terms: true })
  })
})

describe('parseCheckoutForm — noutăți pe email', () => {
  it('„Nu vreau să primesc noutăți” bifat → refuz; nebifat → fără refuz', () => {
    const form = new FormData()
    expect(parseCheckoutForm(form).newsletterOptOut).toBe(false)
    form.set('newsletterOptOut', 'on')
    expect(parseCheckoutForm(form).newsletterOptOut).toBe(true)
  })
})
