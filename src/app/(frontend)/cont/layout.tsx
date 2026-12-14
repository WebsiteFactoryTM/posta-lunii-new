import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { accountEnabled, currentCustomer } from '@/lib/account-session'
import { COMPANY } from '@/lib/legal'
import { logoutAction } from './actions'

import '@/styles/checkout.css'
import '@/styles/account.css'

export const metadata: Metadata = {
  title: { default: 'Contul meu', template: '%s · Contul meu · Poșta Lunii' },
  description: 'Plicurile, livrarea, abonamentul și facturile tale.',
  robots: { index: false, follow: false },
}

/** Contul clientului (F4): pornit doar cu checkout-ul de pe site (`CHECKOUT_ONSITE=1`). */
export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  if (!accountEnabled()) notFound()
  const customer = await currentCustomer()

  return (
    <div className="pl pl-acc-page pl-acc" id="top">
      <header className="pl-legal__header">
        <div className="pl-wrap pl-legal__bar">
          <Link href={customer ? '/cont' : '/'} aria-label={customer ? 'Contul meu' : 'Poșta Lunii — pagina principală'}>
            <Image className="pl-legal__logo" src="/assets/posta-lunii-logo.webp" alt="Poșta Lunii" width={1200} height={291} sizes="150px" priority />
          </Link>
          <div className="pl-acc-bar-actions">
            {customer ? (
              <form action={logoutAction}>
                <button type="submit" className="pl-acc-linkbtn">
                  Ieși din cont
                </button>
              </form>
            ) : (
              <Link className="pl-legal__back" href="/">
                <span aria-hidden="true">←</span> Înapoi la site
              </Link>
            )}
          </div>
        </div>
      </header>

      <main>{children}</main>

      <footer className="pl-acc-foot">
        <div className="pl-wrap">
          <Link href="/termeni-si-conditii">Termeni și condiții</Link>
          <Link href="/politica-de-confidentialitate">Confidențialitate</Link>
          <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
        </div>
      </footer>
    </div>
  )
}
