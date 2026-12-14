import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CheckoutForm } from '@/components/checkout/CheckoutForm'
import { isProductLine } from '@/lib/checkout'
import { isVariantKey } from '@/lib/checkout-form'
import { editionLabel, firstEditionFor } from '@/lib/editions'
import { COMPANY } from '@/lib/legal'
import { checkoutOnsite } from '@/lib/site-texts'

import '@/styles/checkout.css'

export const metadata: Metadata = {
  title: 'Comandă',
  description: 'Alege varianta, livrarea și completează datele pentru plicul tău.',
  alternates: { canonical: '/comanda' },
  robots: { index: false, follow: false },
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

/** Pagina de comandă (§4.3 din PLAN.md). Linkul vine de pe pagina de prețuri: `/comanda?linie=…&varianta=…`. */
export default async function OrderPage({ searchParams }: Props) {
  // Până la lansare (`CHECKOUT_ONSITE=1`) pagina nu există: comenzile merg prin butoanele Stripe.
  const params = await searchParams
  if (!checkoutOnsite()) notFound()
  const line = isProductLine(params.linie) ? params.linie : 'posta-lunii'
  const variant = isVariantKey(params.varianta) ? params.varianta : 'anual-recurent'
  const back = line === 'posta-secreta' ? '/posta-secreta#preturi' : '/#preturi'

  return (
    <div className="pl pl-co-page" id="top">
      <header className="pl-legal__header">
        <div className="pl-wrap pl-legal__bar">
          <Link href="/" aria-label="Poșta Lunii — pagina principală">
            <Image className="pl-legal__logo" src="/assets/posta-lunii-logo.webp" alt="Poșta Lunii" width={1200} height={291} sizes="150px" priority />
          </Link>
          <Link className="pl-legal__back" href={back}>
            <span aria-hidden="true">←</span> Înapoi la prețuri
          </Link>
        </div>
      </header>

      <main className="pl-wrap pl-co-wrap">
        <h1 className="pl-h2 pl-co__title">Comanda ta</h1>
        <CheckoutForm
          initialLine={line}
          initialVariant={variant}
          firstEditionLabel={editionLabel(firstEditionFor(new Date()))}
          canceled={params.anulat === '1'}
        />
      </main>

      <footer className="pl-co-foot">
        <div className="pl-wrap">
          <Link href="/termeni-si-conditii">Termeni și condiții</Link>
          <Link href="/politica-de-confidentialitate">Confidențialitate</Link>
          <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
        </div>
      </footer>
    </div>
  )
}
