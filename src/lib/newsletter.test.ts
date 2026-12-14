import { describe, expect, it } from 'vitest'

import { isUnsubscribeToken, maskEmail, newUnsubscribeToken, statusAfterPaidOrder } from './newsletter'

describe('statusAfterPaidOrder', () => {
  it('client nou care nu a refuzat: abonat, cu temeiul „comandă pe site”', () => {
    expect(statusAfterPaidOrder('none', 'accepted')).toEqual({ status: 'subscribed', source: 'checkout' })
    expect(statusAfterPaidOrder(undefined, 'accepted')).toEqual({ status: 'subscribed', source: 'checkout' })
  })

  it('un refuz anterior rămâne valabil, chiar dacă la comanda nouă nu a bifat „Nu vreau”', () => {
    expect(statusAfterPaidOrder('unsubscribed', 'accepted')).toBeNull()
  })

  it('„Nu vreau” bifat: dezabonat (și cine era abonat)', () => {
    expect(statusAfterPaidOrder('none', 'declined')).toEqual({ status: 'unsubscribed' })
    expect(statusAfterPaidOrder('subscribed', 'declined')).toEqual({ status: 'unsubscribed' })
    expect(statusAfterPaidOrder('unsubscribed', 'declined')).toBeNull()
  })

  it('fără alegere (Payment Links, import, cont): clientul existent e abonat, un refuz rămâne refuz', () => {
    expect(statusAfterPaidOrder('none', null)).toEqual({ status: 'subscribed', source: 'existing' })
    expect(statusAfterPaidOrder(undefined, undefined)).toEqual({ status: 'subscribed', source: 'existing' })
    expect(statusAfterPaidOrder('unsubscribed', null)).toBeNull()
    expect(statusAfterPaidOrder('subscribed', undefined)).toBeNull()
  })

  it('abonat deja: rămâne așa', () => {
    expect(statusAfterPaidOrder('subscribed', 'accepted')).toBeNull()
  })
})

describe('tokenul de dezabonare', () => {
  it('e aleator, lung și sigur în URL', () => {
    const a = newUnsubscribeToken()
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(newUnsubscribeToken()).not.toBe(a)
    expect(isUnsubscribeToken(a)).toBe(true)
  })

  it('acceptă și tokenurile completate din SQL (64 hex), refuză restul', () => {
    expect(isUnsubscribeToken('a'.repeat(64))).toBe(true)
    expect(isUnsubscribeToken('proba')).toBe(false)
    expect(isUnsubscribeToken("x' OR 1=1 --")).toBe(false)
    expect(isUnsubscribeToken(undefined)).toBe(false)
  })
})

describe('maskEmail', () => {
  it('arată doar începutul adresei', () => {
    expect(maskEmail('maria.popescu@gmail.com')).toBe('ma•••@gmail.com')
    expect(maskEmail('a@b.ro')).toBe('a•••@b.ro')
    expect(maskEmail('nimic')).toBe('•••')
  })
})
