import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import { ActionForm } from '@/components/account/ActionForm'
import { LoginForm } from '@/components/account/LoginForm'
import { OrderCard } from '@/components/account/OrderCard'
import { loadAccount } from '@/lib/account'
import { currentCustomer } from '@/lib/account-session'
import { cleanEmail, isEmail, normalizeCode, safeNextPath } from '@/lib/account-token'
import { COMPANY } from '@/lib/legal'
import { newsletterAction, type LoginState } from './actions'

export const metadata: Metadata = { title: 'Contul meu' }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const FLASH: Record<string, React.ReactNode> = {
  livrare: (
    <>
      <b>Livrarea e actualizată.</b> Plicurile care n‑au plecat încă vin la noua adresă. Ți-am trimis confirmarea pe email.
    </>
  ),
  'livrare-awb': (
    <>
      <b>Livrarea e actualizată.</b> Plicul deja predat curierului merge la adresa veche; dacă trebuie redirecționat, scrie-ne. Următoarele vin la noua adresă.
    </>
  ),
  anulat: (
    <>
      <b>Abonamentul e anulat.</b> Nu mai retragem bani după perioada plătită, iar plicurile plătite vin în continuare. Te-ai răzgândit? Îl poți relua de aici.
    </>
  ),
  reluat: (
    <>
      <b>Abonamentul continuă.</b> Plățile și plicurile merg mai departe ca până acum.
    </>
  ),
  card: (
    <>
      <b>Cardul e actualizat.</b> Plățile următoare se fac de pe noul card.
    </>
  ),
  prelungit: (
    <>
      <b>Gata, mai stăm împreună 12 luni.</b> Plata continuă lunar, cu același card. Ți-am trimis detaliile pe email.
    </>
  ),
}

/** `/cont`: conectarea, iar după ea comenzile clientului (F4-1, F4-2). */
export default async function AccountPage({ searchParams }: Props) {
  const params = await searchParams
  const customer = await currentCustomer()
  const next = safeNextPath(one(params.dupa))

  if (!customer) {
    const email = cleanEmail(one(params.email))
    const code = normalizeCode(one(params.cod))
    // Linkul din emailul cu codul completează formularul; conectarea cere tot un clic (scanerele de email nu pot consuma codul).
    const initial: LoginState =
      isEmail(email) && code ? { step: 'code', email, code, resendIn: 0 } : { step: 'email', email: isEmail(email) ? email : '' }
    return (
      <div className="pl-wrap pl-acc-wrap">
        <div className="pl-acc-login">
          {one(params.iesit) === '1' ? (
            <p className="pl-acc-flash" role="status" style={{ textAlign: 'left' }}>
              Ai ieșit din cont. Pe curând!
            </p>
          ) : null}
          <p className="pl-eyebrow" style={{ color: 'var(--brick-600)', margin: '0 0 10px' }}>
            Contul meu
          </p>
          <h1 className="pl-h2">Plicurile tale, într‑un singur loc</h1>
          <p className="pl-acc-login__lead">Vezi ce plic urmează, schimbă adresa, descarcă facturile și gestionează abonamentul.</p>
          <LoginForm initial={initial} next={next} />
          <p className="pl-acc-login__fine" style={{ marginTop: 18 }}>
            Ai nevoie de ajutor? Scrie-ne la <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>.
          </p>
        </div>
      </div>
    )
  }

  if (next && next !== '/cont') redirect(next)

  const payload = await getPayload({ config })
  const orders = await loadAccount(payload, customer)
  const flash = FLASH[one(params.ok) ?? '']
  // Confirmarea apare în cardul comenzii (pagina sare la el); fără comandă, sus.
  const flashFor = orders.some((order) => order.reference === one(params.comanda)) ? one(params.comanda) : null
  const firstName = customer.name?.trim().split(/\s+/)[0]
  const subscribed = customer.newsletter?.status === 'subscribed'
  const newsFlash = one(params.ok) === 'noutati-da' ? 'Gata, primești noutățile noastre.' : one(params.ok) === 'noutati-nu' ? 'Gata, nu mai primești noutăți.' : null

  return (
    <div className="pl-wrap pl-acc-wrap">
      <div className="pl-acc-hello">
        <h1 className="pl-h2">{firstName ? `Bună, ${firstName}!` : 'Bună!'}</h1>
        <p>Contul tău: {customer.email}</p>
      </div>

      {flash && !flashFor ? (
        <p className="pl-acc-flash" role="status">
          {flash}
        </p>
      ) : null}

      {orders.length ? (
        <ol className="pl-acc-orders" aria-label="Comenzile tale">
          {orders.map((order) => (
            <OrderCard key={order.id} order={order} flash={order.reference === flashFor ? flash : undefined} />
          ))}
        </ol>
      ) : (
        <div className="pl-acc-empty">
          <h2>Nu am găsit comenzi plătite</h2>
          <p>
            Pe adresa {customer.email} nu avem încă o comandă plătită. Dacă ai comandat cu altă adresă de email, ieși din cont și intră cu aceea, sau scrie-ne și te ajutăm.
          </p>
          <Link className="pl-btn pl-btn--gold" href="/#preturi">
            Vezi abonamentele <span className="pl-btn__arrow" aria-hidden="true">→</span>
          </Link>
        </div>
      )}

      <section className="pl-acc-news" id="noutati" aria-labelledby="noutati-titlu">
        <h2 id="noutati-titlu">Noutăți pe email</h2>
        {newsFlash ? (
          <p className="pl-acc-flash" role="status">
            <b>{newsFlash}</b>
          </p>
        ) : null}
        <p>
          {subscribed
            ? 'Primești pe email noutăți despre ediții și oferte. Te poți dezabona oricând.'
            : 'Nu primești noutăți pe email. Dacă vrei să afli primul despre edițiile noi și oferte, abonează-te.'}{' '}
          Emailurile despre comenzile tale vin oricum.
        </p>
        <ActionForm
          action={newsletterAction.bind(null, !subscribed)}
          label={subscribed ? 'Nu mai vreau noutăți' : 'Vreau să primesc noutăți'}
          pendingLabel="Se salvează…"
          tone={subscribed ? 'ghost' : 'gold'}
          small
        />
      </section>
    </div>
  )
}
