/**
 * Edițiile plicului: o ediție pe lună, identificată ca `YYYY-MM`.
 *
 * Ce comanzi până la termenul lunii curente primești în ediția lunii următoare
 * (vezi `order-deadline.ts`). Plicul nr. n al unei comenzi este întotdeauna
 * `prima ediție + (n − 1) luni` — nu se calculează din data plății, ca o plată
 * lunară întârziată să nu sară sau să dubleze o lună.
 *
 * Modul pur: folosit și în browser, și pe server.
 */

import { currentDeadline } from './order-deadline'

export type Edition = `${number}-${string}`

const MONTHS = [
  'ianuarie',
  'februarie',
  'martie',
  'aprilie',
  'mai',
  'iunie',
  'iulie',
  'august',
  'septembrie',
  'octombrie',
  'noiembrie',
  'decembrie',
]

const EDITION_RE = /^(\d{4})-(\d{2})$/

export const isEdition = (value: unknown): value is Edition =>
  typeof value === 'string' && EDITION_RE.test(value) && Number(value.slice(5)) >= 1 && Number(value.slice(5)) <= 12

const format = (year: number, month0: number): Edition => `${year}-${String(month0 + 1).padStart(2, '0')}` as Edition

function parse(edition: string): { year: number; month0: number } {
  const match = edition.match(EDITION_RE)
  if (!match) throw new Error(`Ediție invalidă: ${edition}`)
  return { year: Number(match[1]), month0: Number(match[2]) - 1 }
}

/** Ediția pe care o primește cine comandă (sau plătește prima dată) la `date`. */
export function firstEditionFor(date: Date = new Date()): Edition {
  const { year, month } = currentDeadline(date)
  return month === 11 ? format(year + 1, 0) : format(year, month + 1)
}

/** Ediția de după `months` luni. */
export function addMonths(edition: string, months: number): Edition {
  const { year, month0 } = parse(edition)
  const total = year * 12 + month0 + months
  return format(Math.floor(total / 12), total % 12)
}

/** Ediția plicului nr. `sequence` (1…12) al unei comenzi. */
export const editionOf = (firstEdition: string, sequence: number): Edition => addMonths(firstEdition, sequence - 1)

/** „noiembrie 2026”. */
export function editionLabel(edition: string): string {
  const { year, month0 } = parse(edition)
  return `${MONTHS[month0]} ${year}`
}
