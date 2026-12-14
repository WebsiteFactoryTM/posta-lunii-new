import { describe, expect, it } from 'vitest'

import { classifyResendResponse } from './resend-batch'

describe('classifyResendResponse', () => {
  it('lot acceptat: ID-urile în ordinea mesajelor', () => {
    expect(classifyResendResponse(200, { data: [{ id: 'a' }, { id: 'b' }] }, null, 2)).toEqual({ kind: 'sent', ids: ['a', 'b'] })
  })

  it('un singur email acceptat (`POST /emails`)', () => {
    expect(classifyResendResponse(200, { id: 'x' }, null, 1)).toEqual({ kind: 'sent', ids: ['x'] })
  })

  it('răspuns acceptat dar incomplet: tot „trimis” (Resend l-a primit), fără ID-urile lipsă', () => {
    expect(classifyResendResponse(200, { data: [{ id: 'a' }] }, null, 3)).toEqual({ kind: 'sent', ids: ['a', '', ''] })
  })

  it('429: limita pe secundă (cu retry-after) vs. cota contului', () => {
    expect(classifyResendResponse(429, { name: 'rate_limit_exceeded' }, '2', 1)).toEqual({ kind: 'rate-limited', retryAfterMs: 2000 })
    expect(classifyResendResponse(429, null, null, 1)).toEqual({ kind: 'rate-limited', retryAfterMs: 1000 })
    expect(classifyResendResponse(429, { name: 'daily_quota_exceeded', message: 'quota' }, null, 1).kind).toBe('quota')
  })

  it('409: cerere încă în lucru vs. cheie refolosită cu alt conținut', () => {
    expect(classifyResendResponse(409, { name: 'concurrent_idempotent_requests' }, null, 1)).toEqual({ kind: 'busy' })
    expect(classifyResendResponse(409, { name: 'invalid_idempotent_request', message: 'x' }, null, 1).kind).toBe('key-conflict')
  })

  it('cheie / domeniu greșit; date respinse; restul e nesigur', () => {
    expect(classifyResendResponse(401, { message: 'API key is invalid' }, null, 1)).toEqual({ kind: 'auth', message: 'API key is invalid' })
    expect(classifyResendResponse(403, { message: 'domain not verified' }, null, 1).kind).toBe('auth')
    expect(classifyResendResponse(422, { name: 'validation_error', message: 'Invalid `to` field' }, null, 1).kind).toBe('invalid')
    expect(classifyResendResponse(500, null, null, 1)).toEqual({ kind: 'uncertain', message: 'Resend a răspuns 500' })
    expect(classifyResendResponse(503, { message: 'unavailable' }, null, 1).kind).toBe('uncertain')
  })
})
