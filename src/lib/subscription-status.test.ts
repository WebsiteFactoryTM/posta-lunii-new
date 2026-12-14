import { describe, expect, it } from 'vitest'

import { plannedEnd, statusOf } from './subscription-status'

const start = Date.parse('2026-10-16T10:00:00Z') / 1000
const days = (n: number) => start + n * 86_400

describe('statusOf', () => {
  it('stările de bază', () => {
    expect(statusOf({ status: 'active' })).toBe('active')
    expect(statusOf({ status: 'past_due' })).toBe('past_due')
    expect(statusOf({ status: 'unpaid' })).toBe('past_due')
    expect(statusOf({ status: 'canceled' })).toBe('canceled')
    expect(statusOf({ status: 'incomplete_expired' })).toBe('canceled')
  })

  it('anularea la final de perioadă sau cu o dată apropiată: „se oprește”', () => {
    expect(statusOf({ status: 'active', cancel_at_period_end: true, start_date: start })).toBe('canceling')
    expect(statusOf({ status: 'active', cancel_at: days(60), start_date: start })).toBe('canceling')
  })

  it('o dată de oprire pusă manual după a 12-a plată: rămâne activ', () => {
    const sub = { status: 'active', cancel_at: days(365), cancel_at_period_end: false, start_date: start }
    expect(plannedEnd(sub)).toBe(true)
    expect(statusOf(sub)).toBe('active')
  })

  it('anularea clientului peste o dată planificată (cancel_at_period_end) e o anulare', () => {
    const sub = { status: 'active', cancel_at: days(90), cancel_at_period_end: true, start_date: start }
    expect(plannedEnd(sub)).toBe(false)
    expect(statusOf(sub)).toBe('canceling')
  })
})
