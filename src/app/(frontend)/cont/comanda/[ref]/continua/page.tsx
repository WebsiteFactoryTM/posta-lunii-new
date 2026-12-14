import type { Metadata } from 'next'
import Link from 'next/link'

import { ActionForm } from '@/components/account/ActionForm'
import { formatDay, lei } from '@/components/account/OrderCard'
import { EXTENSION_MONTHS } from '@/lib/account-subscription'
import { count } from '@/lib/account-view'
import { addMonths, editionLabel } from '@/lib/editions'
import { extendAction } from '../../../actions'
import { pageOrder } from '../load'

export const metadata: Metadata = { title: 'Încă 12 luni' }

type Props = { params: Promise<{ ref: string }> }

/**
 * Prelungirea abonamentului cu 12 luni (F4-6): pagina la care duce butonul din
 * emailul de reamintire și din cont. Același card, același preț, fără pauză.
 */
export default async function ContinuePage({ params }: Props) {
  const { ref } = await params
  const { order, view, facts } = await pageOrder(ref, 'continua')
  const sub = view.subscription
  const back = `/cont#${view.reference}`

  if (!sub?.canExtend) {
    const ended = !sub || sub.status === 'completed' || sub.status === 'canceled'
    return (
      <div className="pl-wrap pl-acc-wrap">
        <Link className="pl-acc-back" href={back}>
          <span aria-hidden="true">←</span> Înapoi la cont
        </Link>
        <div className="pl-acc-panel">
          <h1 className="pl-h2">{ended ? 'Abonamentul s-a încheiat' : 'Încă nu e momentul'}</h1>
          <p className="pl-acc-panel__lead">
            {ended
              ? 'Ca să primești din nou plicuri, începe un abonament nou. Durează un minut.'
              : sub?.status === 'past_due'
                ? 'Ultima plată nu a trecut. Actualizează întâi cardul din cont, apoi poți continua.'
                : `Abonamentul tău mai are ${count(sub ? sub.total - sub.made : 0, 'plicuri')}. Îți scriem cu o lună înainte de final, ca să alegi dacă vrei să continui.`}
          </p>
          {ended && view.reorder ? (
            <Link className="pl-btn pl-btn--gold" href={view.reorder.href}>
              {view.reorder.label} <span className="pl-btn__arrow" aria-hidden="true">→</span>
            </Link>
          ) : (
            <Link className="pl-btn pl-btn--gold" href={back}>
              Înapoi la cont
            </Link>
          )}
        </div>
      </div>
    )
  }

  const lastEdition = view.envelopes.at(-1)?.edition
  const from = lastEdition ? editionLabel(addMonths(lastEdition, 1)) : null
  const to = lastEdition ? editionLabel(addMonths(lastEdition, EXTENSION_MONTHS)) : null
  const monthly = order.monthlyAmount ?? order.amount ?? null
  const nextPayment = facts?.periodEnd ?? null

  return (
    <div className="pl-wrap pl-acc-wrap">
      <Link className="pl-acc-back" href={back}>
        <span aria-hidden="true">←</span> Înapoi la cont
      </Link>
      <div className="pl-acc-panel">
        <p className="pl-eyebrow" style={{ color: 'var(--brick-600)', margin: 0 }}>
          {view.productName}
        </p>
        <h1 className="pl-h2">Mai stăm împreună încă 12 luni?</h1>
        <p className="pl-acc-panel__lead">Abonamentul continuă exact ca până acum, fără o comandă nouă și fără să scrii din nou datele.</p>
        <ul className="pl-acc-facts">
          {from && to ? (
            <li>
              Încă {EXTENSION_MONTHS} plicuri, fără pauză: din <b>{from}</b> până în <b>{to}</b>.
            </li>
          ) : null}
          <li>
            {monthly ? (
              <>
                Plătești la fel: <b>{lei(monthly)} pe lună</b>, cu același card
              </>
            ) : (
              'Plătești la fel, lunar, cu același card'
            )}
            {nextPayment && sub.made >= sub.total ? <>; prima plată nouă pe {formatDay(nextPayment)}</> : null}.
          </li>
          <li>Plicurile vin la aceeași adresă; o poți schimba oricând din cont.</li>
          <li>Poți anula oricând din cont: nu mai retragem bani după luna deja plătită.</li>
        </ul>
        <ActionForm
          action={extendAction.bind(null, view.reference)}
          label="Da, continui 12 luni"
          pendingLabel="Se prelungește…"
          className="pl-acc-stack"
          alternative={
            <Link className="pl-acc-link pl-acc-link--muted" href={back}>
              Nu acum
            </Link>
          }
        />
      </div>
    </div>
  )
}
