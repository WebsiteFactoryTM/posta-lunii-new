import type { Metadata } from 'next'
import Link from 'next/link'

import { ActionForm } from '@/components/account/ActionForm'
import { formatDay } from '@/components/account/OrderCard'
import { CANCEL_REASONS } from '@/lib/account-subscription'
import { count } from '@/lib/account-view'
import { cancelAction } from '../../../actions'
import { pageOrder } from '../load'

export const metadata: Metadata = { title: 'Anularea abonamentului' }

type Props = { params: Promise<{ ref: string }> }

/** Anularea abonamentului din cont (F4-4): ce se întâmplă, motivul (opțional), confirmarea. */
export default async function CancelPage({ params }: Props) {
  const { ref } = await params
  const { view, facts } = await pageOrder(ref, 'anulare')
  const sub = view.subscription
  const back = `/cont#${view.reference}`

  if (!sub?.canCancel) {
    return (
      <div className="pl-wrap pl-acc-wrap">
        <Link className="pl-acc-back" href={back}>
          <span aria-hidden="true">←</span> Înapoi la cont
        </Link>
        <div className="pl-acc-panel">
          <h1 className="pl-h2">{sub?.status === 'canceling' ? 'Abonamentul e deja anulat' : 'Nu mai e nimic de anulat'}</h1>
          <p className="pl-acc-panel__lead">
            {sub?.status === 'canceling'
              ? 'Nu mai retragem bani după perioada plătită. Plicurile plătite vin în continuare.'
              : 'Abonamentul acesta nu mai are plăți de oprit. Dacă ai o întrebare, scrie-ne și te ajutăm.'}
          </p>
          <Link className="pl-btn pl-btn--gold" href={back}>
            Înapoi la cont
          </Link>
        </div>
      </div>
    )
  }

  const paid = view.envelopes.filter((envelope) => envelope.sequence <= sub.made)
  const lastPaid = paid.at(-1)
  const left = sub.total - sub.made

  return (
    <div className="pl-wrap pl-acc-wrap">
      <Link className="pl-acc-back" href={back}>
        <span aria-hidden="true">←</span> Înapoi la cont
      </Link>
      <div className="pl-acc-panel">
        <h1 className="pl-h2">Anulezi abonamentul?</h1>
        <p className="pl-acc-panel__lead">
          {view.productName}, comanda <span className="pl-acc-nowrap">{view.reference}</span>. Ai plătit {sub.made} din {count(sub.total, 'luni')}.
        </p>
        <ul className="pl-acc-facts">
          <li>
            {facts?.periodEnd ? (
              <>
                Nu se mai retrage nimic de pe card în <b>{formatDay(facts.periodEnd)}</b>.
              </>
            ) : (
              'Nu mai retragem bani de pe card după luna deja plătită.'
            )}
          </li>
          {lastPaid ? (
            <li>
              Plicurile plătite vin în continuare: ultimul va fi cel din <b>{lastPaid.label}</b>.
            </li>
          ) : null}
          <li>
            Renunți la {left === 1 ? 'ultimul plic' : `ultimele ${count(left, 'plicuri')}`} din abonament.
          </li>
          {sub.made < sub.total - 1 ? <li>Dacă te răzgândești, reiei abonamentul din cont până la sfârșitul lunii plătite.</li> : null}
        </ul>

        <ActionForm
          action={cancelAction.bind(null, view.reference)}
          label="Da, anulează"
          pendingLabel="Se anulează…"
          tone="danger"
          className="pl-acc-stack"
          alternativeFirst
          alternative={
            <Link className="pl-btn pl-btn--gold" href={back}>
              Nu, păstrez abonamentul
            </Link>
          }
        >
          <fieldset className="pl-acc-reasons">
            <legend>
              De ce pleci? <span>(opțional, ne ajută să facem plicurile mai bune)</span>
            </legend>
            {Object.entries(CANCEL_REASONS).map(([value, reason]) => (
              <label key={value} className="pl-co__option">
                <input type="radio" name="reason" value={value} />
                <span className="pl-co__option-text">{reason.label}</span>
              </label>
            ))}
          </fieldset>
          <label className="pl-field">
            <span>
              Vrei să ne spui mai mult? <span className="pl-co__optional">(opțional)</span>
            </span>
            <textarea name="comment" rows={3} maxLength={1000} />
          </label>
        </ActionForm>
      </div>
    </div>
  )
}
