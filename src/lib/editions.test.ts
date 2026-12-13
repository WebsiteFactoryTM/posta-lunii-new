import { describe, expect, it } from 'vitest'

import { COUNTRY_OPTIONS, isCountry } from './countries'
import { addMonths, editionLabel, editionOf, firstEditionFor, isEdition } from './editions'

describe('ediții', () => {
  it('comanda din luna curentă primește ediția lunii următoare', () => {
    expect(firstEditionFor(new Date('2026-10-15T12:00:00Z'))).toBe('2026-11')
    expect(firstEditionFor(new Date('2026-12-31T12:00:00Z'))).toBe('2027-01')
  })

  it('ora României decide ziua: 31 octombrie, 23:30 la București, e încă octombrie', () => {
    expect(firstEditionFor(new Date('2026-10-31T21:30:00Z'))).toBe('2026-11')
    // 1 noiembrie, 00:30 la București.
    expect(firstEditionFor(new Date('2026-10-31T22:30:00Z'))).toBe('2026-12')
  })

  it('plicul nr. n = prima ediție + (n − 1) luni, peste ani', () => {
    expect(editionOf('2026-11', 1)).toBe('2026-11')
    expect(editionOf('2026-11', 12)).toBe('2027-10')
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
  })

  it('validare și etichetă', () => {
    expect(isEdition('2026-11')).toBe(true)
    expect(isEdition('2026-13')).toBe(false)
    expect(editionLabel('2027-01')).toBe('ianuarie 2027')
  })
})

describe('țări', () => {
  it('România prima, Europa, Canada și SUA acceptate, restul nu', () => {
    expect(COUNTRY_OPTIONS[0]).toEqual({ code: 'RO', name: 'România' })
    expect(isCountry('NO')).toBe(true)
    expect(isCountry('US')).toBe(true)
    expect(isCountry('CA')).toBe(true)
    expect(isCountry('BR')).toBe(false)
    expect(isCountry('toString')).toBe(false)
  })
})
