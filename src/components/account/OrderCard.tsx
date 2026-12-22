import Link from 'next/link'

import { cardAction, resumeAction } from '@/app/(frontend)/cont/actions'
import { count, type EnvelopeView, type InvoiceView, type OrderView } from '@/lib/account-view'
import { COMPANY } from '@/lib/legal'
import { ActionForm } from './ActionForm'

/**
 * O comandă în cont (F4-2): ce plic urmează, abonamentul (plata următoare,
 * anulare, reluare, prelungire, card), livrarea, plicurile și plățile.
 * Ce se poate face vine din `orderView`; serverul verifică din nou la acțiune.
 */

const dateFormat = new Intl.DateTimeFormat('ro-RO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Bucharest' })
export const formatDay = (value: Date | string) => dateFormat.format(new Date(value))
export const lei = (value: number) => `${value.toLocaleString('ro-RO', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })} lei`

/** „ianuarie 2027” → „Ianuarie 2027”, la început de rând. */
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const mailto = (subject: string) => `mailto:${COMPANY.email}?subject=${encodeURIComponent(subject)}`

function EnvelopeIcon({ envelope }: { envelope: EnvelopeView }) {
  return (
    <li className={`pl-acc-env is-${envelope.state}`} title={`${envelope.label}: ${envelope.stateLabel}`}>
      <svg viewBox="0 0 28 20" aria-hidden="true" focusable="false">
        <rect className="b" x="1" y="1" width="26" height="18" rx="2.5" />
        <path className="f" d="M2.5 3 14 11.5 25.5 3" />
      </svg>
    </li>
  )
}

function Invoice({ invoice, reference }: { invoice: InvoiceView; reference: string }) {
  if (invoice.kind === 'download') {
    return (
      <a href={invoice.href} target="_blank" rel="noopener">
        {invoice.label}
        <span className="pl-sr"> (PDF, se deschide într-o filă nouă)</span>
      </a>
    )
  }
  if (invoice.kind === 'request') return <a href={mailto(`Factură pentru comanda ${reference}`)}>{invoice.label}</a>
  return <span className="pl-muted">{invoice.label}</span>
}

function Tracking({ envelope }: { envelope: EnvelopeView }) {
  if (envelope.trackingUrl) {
    return (
      <a href={envelope.trackingUrl} target="_blank" rel="noopener noreferrer">
        Urmărește coletul<span className="pl-sr"> (Sameday, se deschide într-o filă nouă)</span>
      </a>
    )
  }
  return envelope.awb ? <span className="pl-muted">AWB {envelope.awb}</span> : null
}

function Subscription({ order }: { order: OrderView }) {
  const sub = order.subscription
  if (!sub) return null
  const last = order.envelopes.at(-1)
  const lines: React.ReactNode[] = []

  switch (sub.status) {
    case 'past_due':
      lines.push(
        <p key="due" className="pl-acc-alert" role="status">
          <b>Plata din luna aceasta nu a trecut.</b> Mai încercăm în zilele următoare. Ca să nu se oprească plicurile, actualizează cardul.
        </p>,
      )
      break
    case 'active':
      lines.push(
        <p key="next" className="pl-acc-sub__line">
          {sub.nextPayment ? (
            <>
              Următoarea plată: <b>{lei(sub.nextPayment.amount)}</b>, pe <b>{formatDay(sub.nextPayment.date)}</b>.{' '}
            </>
          ) : null}
          <span className="pl-muted">
            Plata {sub.made} din {sub.total}.
          </span>
        </p>,
      )
      break
    case 'canceling':
      lines.push(
        sub.made >= sub.total ? (
          <p key="end" className="pl-acc-sub__line">
            Ai plătit toate cele {count(sub.total, 'luni')}. {last ? <>Ultimul plic: <b>{last.label}</b>.</> : null}
          </p>
        ) : (
          <p key="end" className="pl-acc-sub__line">
            Abonamentul e anulat{sub.endsOn ? <>: nu se mai retrage nimic de pe card în <b>{formatDay(sub.endsOn)}</b></> : null}. Plicurile deja plătite vin în continuare.
          </p>
        ),
      )
      break
    case 'completed':
      lines.push(
        <p key="done" className="pl-acc-sub__line">
          Abonamentul s-a încheiat: ai primit toate cele {count(sub.total, 'plicuri')}. Mulțumim că ai fost alături de noi!
        </p>,
      )
      break
    default:
      lines.push(
        <p key="off" className="pl-acc-sub__line">
          Abonamentul e oprit. Nu mai retragem bani de pe card.
        </p>,
      )
  }

  if (sub.canExtend) {
    lines.push(
      <div key="extend" className="pl-acc-note">
        <p style={{ margin: '0 0 12px' }}>
          <b>Încă 12 luni?</b> {sub.made >= sub.total ? 'Ai plătit toate lunile.' : 'Mai e o singură plată până la final.'} Continui la același preț și cu același card, fără o comandă
          nouă.
        </p>
        <Link className="pl-btn pl-btn--gold pl-btn--sm" href={`/cont/comanda/${order.reference}/continua`}>
          Continuă 12 luni <span className="pl-btn__arrow" aria-hidden="true">→</span>
        </Link>
      </div>,
    )
  }

  const actions: React.ReactNode[] = []
  if (sub.canUpdateCard) {
    actions.push(
      <ActionForm
        key="card"
        action={cardAction.bind(null, order.reference)}
        label={sub.status === 'past_due' ? 'Actualizează cardul' : 'Schimbă cardul'}
        pendingLabel="Se deschide…"
        tone={sub.status === 'past_due' ? 'gold' : 'ghost'}
        small
      />,
    )
  }
  if (sub.canResume) {
    actions.push(<ActionForm key="resume" action={resumeAction.bind(null, order.reference)} label="Reia abonamentul" pendingLabel="Se reia…" tone="gold" small />)
  }
  if (sub.canCancel) {
    actions.push(
      <Link key="cancel" className="pl-acc-link pl-acc-link--muted" href={`/cont/comanda/${order.reference}/anulare`}>
        Anulează abonamentul
      </Link>,
    )
  }

  return (
    <div className="pl-acc-sub">
      {lines}
      {actions.length ? <div className="pl-acc-actions">{actions}</div> : null}
    </div>
  )
}

/** `flash`: confirmarea ultimei acțiuni pe această comandă, afișată în card. */
export function OrderCard({ order, flash }: { order: OrderView; flash?: React.ReactNode }) {
  const titleId = `comanda-${order.reference}`
  const multi = order.envelopesTotal > 1
  // Plicul care urmează; la o comandă de un plic, plicul ei, oricare i-ar fi starea.
  const next = order.next ?? (multi ? null : (order.envelopes[0] ?? null))
  return (
    <li id={order.reference} className="pl-acc-order" aria-labelledby={titleId}>
      {flash ? (
        <p className="pl-acc-flash" role="status" style={{ margin: 0 }}>
          {flash}
        </p>
      ) : null}
      <div className="pl-acc-order__top">
        <div>
          <h2 className="pl-acc-order__title" id={titleId}>
            {order.productName}
          </h2>
          <p className="pl-acc-order__plan">{order.planLabel}</p>
          <p className="pl-acc-order__ref">
            Comanda <span className="pl-acc-nowrap">{order.reference}</span> · <span className="pl-acc-nowrap">{formatDay(order.createdAt)}</span>
          </p>
        </div>
        <span className={`pl-acc-pill pl-acc-pill--${order.pill.tone}`}>{order.pill.label}</span>
      </div>

      {multi ? (
        <div>
          <ol className="pl-acc-track" aria-hidden="true">
            {order.envelopes.map((envelope) => (
              <EnvelopeIcon key={envelope.sequence} envelope={envelope} />
            ))}
          </ol>
          <p className="pl-acc-track-caption">
            <b>
              {order.delivered} din {count(order.envelopesTotal, 'plicuri')}
            </b>{' '}
            trimise
          </p>
        </div>
      ) : null}

      {next ? (
        <div className="pl-acc-next">
          <span className="pl-acc-next__label">{multi ? 'Plicul următor' : 'Plicul tău'}</span>
          <span className="pl-acc-next__value">
            {cap(next.label)} · <span className={`pl-acc-state is-${next.state}`}>{next.stateLabel}</span>
          </span>
          <Tracking envelope={next} />
        </div>
      ) : null}

      <Subscription order={order} />

      <section className="pl-acc-section" aria-label="Livrare">
        <div className="pl-acc-section__head">
          <h3 className="pl-acc-section__title">Livrare</h3>
          {order.canChangeDelivery ? (
            <Link className="pl-acc-link" href={`/cont/comanda/${order.reference}/livrare`} aria-label={`Schimbă livrarea comenzii ${order.reference}`}>
              Schimbă
            </Link>
          ) : null}
        </div>
        <address className="pl-acc-address">
          {order.delivery.recipient ? (
            <>
              <b>{order.delivery.recipient}</b>
              <br />
            </>
          ) : null}
          <span className="pl-muted">{order.delivery.method}</span>
          {order.delivery.lines.map((line) => (
            <span key={line}>
              <br />
              {line}
            </span>
          ))}
        </address>
      </section>

      {order.envelopes.length ? (
        <details className="pl-acc-details">
          <summary>
            Plicurile{' '}
            <span>
              {order.delivered}/{order.envelopesTotal}
            </span>
          </summary>
          <ul className="pl-acc-rows">
            {order.envelopes.map((envelope) => (
              <li key={envelope.sequence}>
                <span className="pl-acc-rows__main">
                  <b>{cap(envelope.label)}</b>
                  {multi ? <span>Plicul {envelope.sequence}</span> : null}
                </span>
                <span className="pl-acc-rows__side">
                  <span className={`pl-acc-state is-${envelope.state}`}>{envelope.stateLabel}</span>
                  <Tracking envelope={envelope} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {order.payments.length ? (
        <details className="pl-acc-details">
          <summary>
            Plăți și facturi <span>{order.payments.length}</span>
          </summary>
          <ul className="pl-acc-rows">
            {order.payments.map((payment) => (
              <li key={payment.id}>
                <span className="pl-acc-rows__main">
                  <b>{payment.label}</b>
                  <span>
                    {formatDay(payment.paidAt)} · {lei(payment.amount)}
                    {payment.refunded ? ' · rambursată' : ''}
                  </span>
                </span>
                <span className="pl-acc-rows__side">
                  <Invoice invoice={payment.invoice} reference={order.reference} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="pl-acc-order__foot">
        {order.reorder ? (
          <Link className="pl-btn pl-btn--ghost pl-btn--sm" href={order.reorder.href}>
            {order.reorder.label}
          </Link>
        ) : null}
        <a className="pl-acc-link pl-acc-link--muted" href={mailto(`Comanda ${order.reference}`)}>
          Ai o întrebare? Scrie-ne
        </a>
      </div>
    </li>
  )
}
