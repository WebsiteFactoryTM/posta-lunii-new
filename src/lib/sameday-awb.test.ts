import { describe, expect, it } from 'vitest'

import { awbProblems, buildAwbForm, normalizePhone, SamedayAwbValidationError, type SamedayAwbInput } from './sameday-awb'

const base: SamedayAwbInput = {
  pickupPointId: 479077,
  serviceId: 15,
  packageType: 'envelope',
  weightKg: 0.2,
  lockerId: 2,
  reference: 'PL-20261213-ABC123 / 2027-01',
  recipient: {
    name: 'Ana Pop',
    phone: '0722 123 456',
    email: 'ana@example.com',
    address: 'Sos. Oltenitei, Nr. 2',
    cityId: 4,
    countyId: 1,
    postalCode: '044501',
  },
}

describe('buildAwbForm', () => {
  it('scrie câmpurile cu paranteze, ca SDK-ul PHP', () => {
    const form = buildAwbForm(base)
    expect(form.get('pickupPoint')).toBe('479077')
    expect(form.get('service')).toBe('15')
    expect(form.get('packageType')).toBe('1')
    expect(form.get('packageWeight')).toBe('0.2')
    expect(form.get('parcels[0][weight]')).toBe('0.2')
    expect(form.get('awbRecipient[name]')).toBe('Ana Pop')
    expect(form.get('awbRecipient[phoneNumber]')).toBe('0722123456')
    expect(form.get('awbRecipient[city]')).toBe('4')
    expect(form.get('awbRecipient[county]')).toBe('1')
    expect(form.get('lockerLastMile')).toBe('2')
    expect(form.get('cashOnDelivery')).toBe('0')
    expect(form.get('clientInternalReference')).toBe(base.reference)
  })

  it('fără easybox nu trimite lockerLastMile', () => {
    const form = buildAwbForm({ ...base, lockerId: null, serviceId: 7 })
    expect(form.has('lockerLastMile')).toBe(false)
  })

  it('refuză o cerere incompletă, cu motivele în română', () => {
    const input = { ...base, weightKg: 0.05, recipient: { ...base.recipient, phone: '07', cityId: 0 } }
    expect(awbProblems(input)).toEqual([
      'destinatarul nu are un telefon valid',
      'lipsește localitatea (ID Sameday)',
      'greutatea trebuie să fie cel puțin 0.1 kg',
    ])
    expect(() => buildAwbForm(input)).toThrow(SamedayAwbValidationError)
  })

  it('normalizează telefonul', () => {
    expect(normalizePhone('+40 (722) 123-456')).toBe('+40722123456')
    expect(normalizePhone('0722.123.456')).toBe('0722123456')
  })
})
