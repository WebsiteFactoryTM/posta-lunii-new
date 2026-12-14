import type { Metadata } from 'next'
import Link from 'next/link'

import { DeliveryForm, type DeliveryValues } from '@/components/account/DeliveryForm'
import { allowedMethods } from '@/lib/account-delivery'
import { HOME_COUNTRY } from '@/lib/countries'
import type { Order } from '@/payload-types'
import { deliveryAction } from '../../../actions'
import { pageOrder } from '../load'

export const metadata: Metadata = { title: 'Schimbă livrarea' }

type Props = { params: Promise<{ ref: string }> }

/** Valorile de pornire ale formularului: ce e salvat pe comandă (la comenzile vechi, doar numele și telefonul). */
function initialValues(order: Order): DeliveryValues {
  const method = allowedMethods(order.deliveryMethod)[0]
  const d = order.delivery ?? {}
  const international = method === 'posta-international'
  const country = international ? (d.country && d.country !== HOME_COUNTRY ? d.country : '') : HOME_COUNTRY
  return {
    method: order.deliveryMethod === 'sameday-easybox' ? 'sameday-easybox' : method,
    name: order.name ?? '',
    phone: order.phone ?? '',
    country,
    county: d.county ?? '',
    city: d.city ?? '',
    street: d.street ?? '',
    details: d.details ?? '',
    postalCode: d.postalCode ?? '',
    locker:
      order.deliveryMethod === 'sameday-easybox' && d.lockerId
        ? { lockerId: d.lockerId, name: d.lockerName ?? 'Easybox', address: d.lockerAddress ?? '', city: null, county: null, postalCode: null, lat: null, lng: null }
        : null,
  }
}

/** Schimbarea livrării din cont (F4-3): destinatar, adresă sau easybox, la același preț. */
export default async function DeliveryPage({ params }: Props) {
  const { ref } = await params
  const { order, view } = await pageOrder(ref, 'livrare')
  const back = `/cont#${view.reference}`

  if (!view.canChangeDelivery) {
    return (
      <div className="pl-wrap pl-acc-wrap">
        <Link className="pl-acc-back" href={back}>
          <span aria-hidden="true">←</span> Înapoi la cont
        </Link>
        <div className="pl-acc-panel">
          <h1 className="pl-h2">Toate plicurile au plecat</h1>
          <p className="pl-acc-panel__lead">Comanda aceasta nu mai are plicuri de trimis, deci nu mai e nimic de schimbat la livrare. Dacă ai o întrebare, scrie-ne.</p>
          <Link className="pl-btn pl-btn--gold" href={back}>
            Înapoi la cont
          </Link>
        </div>
      </div>
    )
  }

  const methods = allowedMethods(order.deliveryMethod)
  const legacy = !order.delivery?.street && !order.delivery?.lockerId && Boolean(order.shippingAddress)

  return (
    <div className="pl-wrap pl-acc-wrap">
      <Link className="pl-acc-back" href={back}>
        <span aria-hidden="true">←</span> Înapoi la cont
      </Link>
      <div className="pl-acc-panel">
        <h1 className="pl-h2">Schimbă livrarea</h1>
        <p className="pl-acc-panel__lead">
          {view.productName}, comanda <span className="pl-acc-nowrap">{view.reference}</span>. Noua adresă se folosește pentru toate plicurile care n‑au plecat încă.
        </p>
        {legacy ? (
          <div className="pl-acc-note">
            <b>Acum livrăm la:</b>
            <br />
            {view.delivery.lines.map((line) => (
              <span key={line}>
                {line}
                <br />
              </span>
            ))}
          </div>
        ) : null}
        {methods.length === 1 ? (
          <p className="pl-muted" style={{ margin: 0, fontSize: 15 }}>
            Livrare: {view.delivery.method}. Pentru altă metodă de livrare, scrie-ne: se schimbă și prețul transportului.
          </p>
        ) : null}
        <DeliveryForm action={deliveryAction.bind(null, view.reference)} methods={methods} initial={initialValues(order)} />
      </div>
    </div>
  )
}
