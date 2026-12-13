'use client'

/** Pe pagina unui cupon: în câte comenzi plătite a fost folosit, cu legătură spre ele. */
import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { useEffect, useState } from 'react'

const ordersQuery = (code: string) => `where[couponCode][equals]=${encodeURIComponent(code)}&where[paymentStatus][equals]=paid`

async function fetchUsage(code: string): Promise<number | null> {
  const response = await fetch(`/api/orders/count?${ordersQuery(code)}`, { credentials: 'include' })
  if (!response.ok) return null
  const body = (await response.json()) as { totalDocs?: number }
  return body.totalDocs ?? null
}

export function CouponUsage() {
  const { id } = useDocumentInfo()
  const code = useFormFields(([fields]) => fields.code?.initialValue as string | undefined)
  const [count, setCount] = useState<number | null>(null)

  useEffect(() => {
    if (!id || !code) return
    fetchUsage(code)
      .then(setCount)
      .catch(() => setCount(null))
  }, [id, code])

  if (!id || !code) return null

  return (
    <div className="pl-adm__card" style={{ marginBottom: 16 }}>
      <div className="pl-adm__head">
        <strong>{count === null ? 'Utilizări: …' : count === 1 ? 'Folosit într-o comandă plătită' : `Folosit în ${count} comenzi plătite`}</strong>
        {count ? <a href={`/admin/collections/orders?${ordersQuery(code)}`}>Vezi comenzile</a> : null}
      </div>
    </div>
  )
}
