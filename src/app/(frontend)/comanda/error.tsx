'use client'

import Link from 'next/link'
import { useEffect } from 'react'

/**
 * Pagina de comandă nu s-a putut afișa (bază de date sau server indisponibil).
 * Datele scrise rămân în browser: după „Încearcă din nou” formularul le reia.
 */
export default function CheckoutError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error('[posta-lunii] pagina de comandă', error)
  }, [error])

  return (
    <div className="pl pl-grain">
      <section className="pl-closing" style={{ paddingBottom: 110, minHeight: '60vh' }}>
        <div className="pl-wrap">
          <h1 className="pl-h2" style={{ marginBottom: 18 }}>
            Pagina de comandă nu s-a încărcat
          </h1>
          <p className="pl-closing__for">Ceva n-a mers la noi, nu la tine. Încearcă din nou peste un minut; datele scrise rămân.</p>
          <p style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="pl-btn pl-btn--gold" onClick={() => retry()}>
              Încearcă din nou
            </button>
            <Link className="pl-btn pl-btn--ghost" href="/">
              Înapoi la Poșta Lunii
            </Link>
          </p>
        </div>
      </section>
    </div>
  )
}
