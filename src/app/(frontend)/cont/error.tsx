'use client'

import Link from 'next/link'
import { useEffect } from 'react'

/** Contul nu s-a putut afișa (bază de date sau server indisponibil). */
export default function AccountError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error('[posta-lunii] contul clientului', error)
  }, [error])

  return (
    <div className="pl-wrap pl-acc-wrap">
      <div className="pl-acc-panel">
        <h1 className="pl-h2">Contul nu s-a încărcat</h1>
        <p className="pl-acc-panel__lead">Ceva n‑a mers la noi, nu la tine. Încearcă din nou peste un minut.</p>
        <div className="pl-acc-buttons">
          <button type="button" className="pl-btn pl-btn--gold" onClick={() => retry()}>
            Încearcă din nou
          </button>
          <Link className="pl-acc-link pl-acc-link--muted" href="/">
            Înapoi la Poșta Lunii
          </Link>
        </div>
      </div>
    </div>
  )
}
