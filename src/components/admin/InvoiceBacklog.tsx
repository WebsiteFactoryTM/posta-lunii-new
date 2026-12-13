'use client'

/**
 * Deasupra listei de plăți (F3-5): câte plăți au factura cu probleme, cu
 * legătură spre ele. „Eroare” se poate emite din nou din Fișa comenzii;
 * „de verificat” cere întâi o privire în SmartBill (poate există deja).
 */
import { useEffect, useState } from 'react'

const QUERIES = {
  failed: 'where[invoiceStatus][equals]=failed',
  check: 'where[invoiceStatus][equals]=needs-check',
} as const
// `issuing` rămas fără rezultat devine „de verificat” la cronul de noapte (`runInvoiceBacklog`).

async function count(query: string): Promise<number> {
  const response = await fetch(`/api/payments/count?${query}`, { credentials: 'include' })
  if (!response.ok) return 0
  return ((await response.json()) as { totalDocs?: number }).totalDocs ?? 0
}

export function InvoiceBacklog() {
  const [counts, setCounts] = useState<{ failed: number; check: number } | null>(null)

  useEffect(() => {
    Promise.all([count(QUERIES.failed), count(QUERIES.check)])
      .then(([failed, check]) => setCounts({ failed, check }))
      .catch(() => setCounts(null))
  }, [])

  if (!counts || (!counts.failed && !counts.check)) return null

  return (
    <div className="pl-adm__notice" style={{ marginBottom: 16 }}>
      <strong>Plăți fără factură:</strong>{' '}
      {counts.failed > 0 && (
        <a href={`/admin/collections/payments?${QUERIES.failed}`}>
          {counts.failed} cu eroare (se pot emite din Fișa comenzii)
        </a>
      )}
      {counts.failed > 0 && counts.check > 0 && ' · '}
      {counts.check > 0 && (
        <a href={`/admin/collections/payments?${QUERIES.check}`}>
          {counts.check} de verificat în SmartBill
        </a>
      )}
    </div>
  )
}
