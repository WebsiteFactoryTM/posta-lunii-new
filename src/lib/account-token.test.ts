import { describe, expect, it } from 'vitest'

import { accountKey, codeMatches, hashLoginCode, newLoginCode, normalizeCode, safeNextPath, signSession, verifySession } from './account-token'

const key = accountKey('secret-de-test')
const now = 1_800_000_000

describe('codul de conectare', () => {
  it('are 6 cifre', () => {
    for (let i = 0; i < 50; i++) expect(newLoginCode()).toMatch(/^\d{6}$/)
  })

  it('se potrivește doar pentru clientul lui', () => {
    const hash = hashLoginCode(key, 7, '012345')
    expect(codeMatches(key, 7, '012345', hash)).toBe(true)
    expect(codeMatches(key, 8, '012345', hash)).toBe(false)
    expect(codeMatches(key, 7, '012346', hash)).toBe(false)
    expect(codeMatches(key, 7, '012345', null)).toBe(false)
    expect(codeMatches(accountKey('alt-secret'), 7, '012345', hash)).toBe(false)
  })

  it('acceptă codul lipit cu spații sau liniuțe', () => {
    expect(normalizeCode(' 123 456 ')).toBe('123456')
    expect(normalizeCode('123-4567')).toBe('123456')
    expect(normalizeCode(undefined)).toBe('')
  })
})

describe('sesiunea', () => {
  const token = signSession(key, { customerId: 42, version: 3, expiresAt: now + 60 })

  it('e valabilă până expiră', () => {
    expect(verifySession(key, token, now)).toEqual({ customerId: 42, version: 3, expiresAt: now + 60 })
    expect(verifySession(key, token, now + 60)).toBeNull()
  })

  it('nu acceptă cookie-uri modificate sau semnate cu altă cheie', () => {
    expect(verifySession(key, token.replace(/^42\./, '43.'), now)).toBeNull()
    expect(verifySession(key, token.replace('.3.', '.4.'), now)).toBeNull()
    expect(verifySession(accountKey('alt-secret'), token, now)).toBeNull()
    expect(verifySession(key, `${token}x`, now)).toBeNull()
    expect(verifySession(key, '', now)).toBeNull()
    expect(verifySession(key, 'a.b.c.d', now)).toBeNull()
  })
})

describe('pagina de după conectare', () => {
  it('rămâne în cont', () => {
    expect(safeNextPath('/cont')).toBe('/cont')
    expect(safeNextPath('/cont/comanda/PL-20261213-741BD4/continua')).toBe('/cont/comanda/PL-20261213-741BD4/continua')
  })

  it('refuză alte site-uri și alte pagini', () => {
    for (const bad of ['//evil.ro', 'https://evil.ro', '/cont/../admin', '/admin', '/cont?x=1', '/contx', '/cont//evil.ro', null, 5]) {
      expect(safeNextPath(bad)).toBeNull()
    }
  })
})
