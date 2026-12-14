import type { Metadata } from 'next'
import Link from 'next/link'
import { getPayload } from 'payload'
import config from '@payload-config'

import { LegalPage } from '@/components/LegalPage'
import { COMPANY } from '@/lib/legal'
import { maskEmail } from '@/lib/newsletter'
import { TEST_UNSUBSCRIBE_TOKEN } from '@/lib/newsletter-email'
import { customerByUnsubscribeToken } from '@/lib/newsletter-preferences'
import { resubscribeAction, unsubscribeAction } from './actions'

import '@/styles/account.css'

export const metadata: Metadata = {
  title: 'Noutăți pe email',
  robots: { index: false, follow: false },
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const ORDERS_NOTE = 'Emailurile despre comenzile tale (confirmări, facturi, livrare) vin în continuare, oricare ar fi alegerea de aici.'

function Button({ action, label, tone = 'gold' }: { action: () => Promise<void>; label: string; tone?: 'gold' | 'ghost' }) {
  return (
    <form action={action} style={{ margin: '20px 0' }}>
      <button type="submit" className={`pl-btn pl-btn--${tone}`}>
        {label}
      </button>
    </form>
  )
}

/**
 * `/dezabonare?t=…` (F6-1): linkul din subsolul fiecărui newsletter. Pagina
 * cere un clic de confirmare (un GET nu schimbă nimic: scanerele de linkuri
 * din email deschid pagina fără să dezaboneze pe nimeni).
 */
export default async function UnsubscribePage({ searchParams }: Props) {
  const params = await searchParams
  const token = one(params.t) ?? ''
  const ok = one(params.ok)

  if (token === TEST_UNSUBSCRIBE_TOKEN) {
    return (
      <LegalPage title="Noutăți pe email" hideUpdated>
        <p>Acesta e linkul din emailul de probă. Un client ar ajunge aici ca să se dezaboneze dintr-un clic; pentru probă nu s-a schimbat nimic.</p>
      </LegalPage>
    )
  }

  const payload = await getPayload({ config })
  const customer = await customerByUnsubscribeToken(payload, token)
  if (!customer || ok === 'invalid') {
    return (
      <LegalPage title="Noutăți pe email" hideUpdated>
        <p>
          Linkul nu mai e valid. Scrie-ne la <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> și te scoatem noi din listă, sau alege din{' '}
          <Link href="/cont">contul tău</Link>.
        </p>
      </LegalPage>
    )
  }

  const email = maskEmail(customer.email)
  const subscribed = customer.newsletter?.status === 'subscribed'

  return (
    <LegalPage title="Noutăți pe email" hideUpdated>
      {ok === 'eroare' ? (
        <p className="pl-acc-alert" role="alert">
          Nu am putut salva alegerea acum. Încearcă din nou peste un minut sau scrie-ne la {COMPANY.email}.
        </p>
      ) : null}
      {subscribed ? (
        <>
          {ok === 'abonat' ? (
            <p className="pl-acc-flash" role="status">
              <b>Bine ai revenit!</b> Primești din nou noutățile noastre.
            </p>
          ) : null}
          <p>
            Adresa <b>{email}</b> primește noutăți de la Poșta Lunii despre ediții și oferte. Nu le mai vrei?
          </p>
          <Button action={unsubscribeAction.bind(null, token)} label="Da, dezabonează-mă" />
          <p className="pl-muted">{ORDERS_NOTE}</p>
        </>
      ) : (
        <>
          {ok === 'dezabonat' ? (
            <p className="pl-acc-flash" role="status">
              <b>Gata, te-am dezabonat.</b> Nu mai primești noutăți de la noi.
            </p>
          ) : (
            <p>
              Adresa <b>{email}</b> nu primește noutăți de la Poșta Lunii.
            </p>
          )}
          <p className="pl-muted">{ORDERS_NOTE}</p>
          <Button action={resubscribeAction.bind(null, token)} label="M-am răzgândit, vreau noutăți" tone="ghost" />
        </>
      )}
    </LegalPage>
  )
}
