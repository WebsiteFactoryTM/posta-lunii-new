import { PDFDocument } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'

// Modulul importă clientul Sameday și AWB-ul (cu Payload); testele de aici ating doar funcțiile pure.
vi.mock('./awb', () => ({ cancelShipmentAwb: vi.fn(), issueShipmentAwb: vi.fn(), shipmentLabel: vi.fn() }))
vi.mock('./sameday', () => ({ downloadLabel: vi.fn(), samedayDryRun: () => true }))

const { dispatchEdition, mergePdfs, toCsv } = await import('./shipments-admin')

async function pdf(pages: number) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([298, 420])
  return doc.save()
}

describe('mergePdfs', () => {
  it('pune toate paginile, în ordine, într-un singur PDF', async () => {
    const merged = await PDFDocument.load(await mergePdfs([await pdf(1), await pdf(2), await pdf(1)]))
    expect(merged.getPageCount()).toBe(4)
    expect(merged.getPage(0).getSize()).toEqual({ width: 298, height: 420 })
  })
})

describe('toCsv', () => {
  it('BOM, „;”, ghilimele și rânduri noi escapate', () => {
    expect(toCsv([['a;b', 'x"y', 'r\nq', '']])).toBe('﻿"a;b";"x""y";"r\nq";\r\n')
  })
})

describe('dispatchEdition', () => {
  it('ediția lunii următoare, după ora României', () => {
    expect(dispatchEdition(new Date('2026-12-13T10:00:00Z'))).toBe('2027-01')
    // 31 ianuarie, 23:30 UTC = 1 februarie în România.
    expect(dispatchEdition(new Date('2027-01-31T23:30:00Z'))).toBe('2027-03')
    expect(dispatchEdition(new Date('2027-05-15T12:00:00Z'))).toBe('2027-06')
  })
})
