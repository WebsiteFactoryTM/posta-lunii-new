import { describe, expect, it } from 'vitest'

import { firstEditionFor } from './editions'
import { integralReminderDue, reminderDueForPayment } from './renewal'

describe('reamintirea dinaintea ultimei luni (F4-6)', () => {
  it('abonamentul lunar: la plata penultimă, doar dacă abonamentul merge', () => {
    const order = { variant: 'anual-recurent' as const, envelopesTotal: 12, subscriptionStatus: 'active' as const }
    expect(reminderDueForPayment(order, 10)).toBe(false)
    expect(reminderDueForPayment(order, 11)).toBe(true)
    expect(reminderDueForPayment(order, 12)).toBe(false)
    expect(reminderDueForPayment({ ...order, subscriptionStatus: 'canceling' }, 11)).toBe(false)
    // Prelungit la 24: reamintirea vine la a 23-a plată, nu la a 11-a.
    expect(reminderDueForPayment({ ...order, envelopesTotal: 24 }, 11)).toBe(false)
    expect(reminderDueForPayment({ ...order, envelopesTotal: 24 }, 23)).toBe(true)
    expect(reminderDueForPayment({ ...order, variant: 'anual-integral' }, 11)).toBe(false)
  })

  it('integralul: când se pregătește penultimul sau ultimul plic', () => {
    // Prima ediție 2026-01 → penultima 2026-11, ultima 2026-12.
    const order = { variant: 'anual-integral' as const, envelopesTotal: 12, firstEdition: '2026-01', createdAt: '2025-12-10T10:00:00.000Z' }
    const at = (edition: string) => {
      // O zi în care ediția pregătită e `edition`.
      for (let day = new Date('2025-11-01T10:00:00Z'); day < new Date('2027-06-01'); day = new Date(day.getTime() + 86_400_000)) {
        if (firstEditionFor(day) === edition) return integralReminderDue(order, day)
      }
      throw new Error(`nicio zi pentru ${edition}`)
    }
    expect(at('2026-10')).toBe(false)
    expect(at('2026-11')).toBe(true)
    expect(at('2026-12')).toBe(true)
    expect(at('2027-01')).toBe(false)
    expect(integralReminderDue({ ...order, variant: 'anual-recurent' }, new Date('2026-11-05T10:00:00.000Z'))).toBe(false)
  })
})
