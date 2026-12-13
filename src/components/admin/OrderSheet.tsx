'use client'

/**
 * Fișa comenzii (D-06): primul lucru de pe pagina unei comenzi, pentru cel
 * care pregătește plicurile. De sus în jos: către cine, ce, cât, plicurile
 * (cu AWB-ul Sameday pe fiecare) și plățile. Nu calculează nimic: citește
 * comanda salvată, plicurile și plățile prin API-ul REST al adminului.
 *
 * Model: `petzaniverse-repo/src/components/admin/OrderSheet.tsx`, mult simplificat.
 * Factura e pe fiecare plată (F3-3): starea, „Emite factura”, PDF-ul.
 */
import { useDocumentInfo } from '@payloadcms/ui'
import { useCallback, useEffect, useState } from 'react'

import { PRODUCT_LINES, VARIANTS } from '@/lib/checkout'
import { countryName } from '@/lib/countries'
import { editionLabel } from '@/lib/editions'
import { DELIVERY_METHODS } from '@/lib/pricing'
import type { Order, Payment } from '@/payload-types'

import { AwbButtons, DELIVERY_LABEL, isBlocked, outcomeText, outcomeTone, STATUS_LABEL, type AwbAction, type AwbOutcome, type ShipmentLite } from './awb-actions'
import { invoiceCell, InvoiceButtons, invoiceOutcomeText } from './invoice-actions'

const lei = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : `${new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(value)} lei`

const date = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Bucharest' }).format(new Date(iso)) : '—'

const PAYMENT_STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'err' | '' }> = {
  pending: { label: 'Neplătită (ciornă)', tone: 'warn' },
  paid: { label: 'Plătită', tone: 'ok' },
  failed: { label: 'Plată eșuată', tone: 'err' },
  refunded: { label: 'Rambursată', tone: 'err' },
}

const SUBSCRIPTION_STATUS: Record<string, string> = {
  active: 'Abonament activ',
  past_due: 'Plată lunară restantă',
  canceling: 'Se oprește la final de perioadă',
  canceled: 'Abonament anulat',
  completed: 'Abonament încheiat',
}

type Sheet = { order: Order; shipments: ShipmentLite[]; payments: Payment[] }

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: 'include' })
  if (!response.ok) throw new Error(`${response.status}`)
  return response.json() as Promise<T>
}

async function loadSheet(id: string | number): Promise<Sheet> {
  const where = `where[order][equals]=${id}&sort=sequence&limit=100&depth=0`
  const [order, shipments, payments] = await Promise.all([
    getJson<Order>(`/api/orders/${id}?depth=0`),
    getJson<{ docs: ShipmentLite[] }>(`/api/shipments?${where}`),
    getJson<{ docs: Payment[] }>(`/api/payments?${where}`),
  ])
  return { order, shipments: shipments.docs, payments: payments.docs }
}

function stripeUrl(order: Order) {
  const base = `https://dashboard.stripe.com/${order.livemode ? '' : 'test/'}`
  if (order.stripeSubscriptionId) return `${base}subscriptions/${order.stripeSubscriptionId}`
  if (order.stripeCustomerId) return `${base}customers/${order.stripeCustomerId}`
  return null
}

export function OrderSheet() {
  const { id } = useDocumentInfo()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<Record<number, { text: string; tone: string }>>({})
  const [invoiceResults, setInvoiceResults] = useState<Record<number, { text: string; ok: boolean }>>({})

  const reload = useCallback(() => {
    if (!id) return
    loadSheet(id)
      .then((next) => {
        setSheet(next)
        setError(null)
      })
      .catch(() => setError('Fișa nu a putut fi încărcată.'))
  }, [id])

  useEffect(reload, [reload])

  if (!id) return null
  if (error) return <div className="pl-adm__notice">{error}</div>
  if (!sheet) return <div className="pl-adm__muted" style={{ marginBottom: 24 }}>Se încarcă fișa comenzii…</div>

  const { order, shipments, payments } = sheet
  const method = order.deliveryMethod ?? 'posta-romana'
  const d = order.delivery ?? {}
  const easybox = method === 'sameday-easybox'
  const payment = PAYMENT_STATUS[order.paymentStatus ?? 'paid'] ?? PAYMENT_STATUS.paid
  const live = shipments.filter((s) => s.status !== 'canceled')
  const sent = live.filter((s) => s.status === 'sent' || s.status === 'delivered' || s.status === 'awb-issued').length
  const paidTotal = payments.reduce((sum, p) => sum + (p.amount ?? 0) - (p.refundedAmount ?? 0), 0)
  const stripe = stripeUrl(order)

  const done = (shipmentId: number) => (outcome: AwbOutcome, action: AwbAction) => {
    setResults((prev) => ({ ...prev, [shipmentId]: { text: outcomeText(outcome, action), tone: outcomeTone(outcome) } }))
    reload()
  }

  const invoiceDone = (paymentId: number) => (outcome: Parameters<typeof invoiceOutcomeText>[0]) => {
    setInvoiceResults((prev) => ({ ...prev, [paymentId]: invoiceOutcomeText(outcome) }))
    reload()
  }

  const address = easybox
    ? [d.lockerName, d.lockerAddress].filter(Boolean).join('\n')
    : d.city
      ? [d.street, d.details, [d.postalCode, d.city].filter(Boolean).join(' '), d.county, d.country && d.country !== 'RO' ? countryName(d.country) : null]
          .filter(Boolean)
          .join('\n')
      : order.shippingAddress

  return (
    <div className="pl-adm">
      <div className="pl-adm__card">
        <div className="pl-adm__head">
          <h3>{order.reference}</h3>
          <span className={`pl-adm__badge pl-adm__badge--${payment.tone}`}>{payment.label}</span>
          {order.subscriptionStatus && <span className="pl-adm__badge">{SUBSCRIPTION_STATUS[order.subscriptionStatus]}</span>}
          {order.livemode === false && <span className="pl-adm__badge pl-adm__badge--warn">Stripe TEST</span>}
          <span className="pl-adm__muted">
            {date(order.createdAt)} · {order.source === 'site' ? 'comandă de pe site' : order.source === 'import' ? 'importată din Stripe' : 'Payment Link'}
          </span>
          {stripe && (
            <a href={stripe} target="_blank" rel="noreferrer" className="pl-adm__muted">
              Vezi în Stripe ↗
            </a>
          )}
        </div>
      </div>

      <div className="pl-adm__grid pl-adm__grid--3">
        <section className="pl-adm__card">
          <h4>Către cine</h4>
          <dl className="pl-adm__dl">
            <dt>Nume</dt>
            <dd>{order.name || '—'}</dd>
            <dt>Telefon</dt>
            <dd>{order.phone ? <a href={`tel:${order.phone}`}>{order.phone}</a> : '—'}</dd>
            <dt>Email</dt>
            <dd>{order.email ? <a href={`mailto:${order.email}`}>{order.email}</a> : '—'}</dd>
            <dt>Livrare</dt>
            <dd>
              <strong>{DELIVERY_METHODS[method]}</strong>
            </dd>
            <dt>{easybox ? 'Easybox' : 'Adresa'}</dt>
            <dd>{address || '—'}</dd>
          </dl>
        </section>

        <section className="pl-adm__card">
          <h4>Ce</h4>
          <dl className="pl-adm__dl">
            <dt>Produs</dt>
            <dd>{PRODUCT_LINES[order.productLine ?? 'posta-lunii']}</dd>
            <dt>Varianta</dt>
            <dd>{order.variant ? VARIANTS[order.variant] : '—'}</dd>
            <dt>Plicuri</dt>
            <dd>
              {order.envelopesTotal ?? '—'} în total · {live.length} create · {sent} cu AWB / expediate
            </dd>
            <dt>Prima ediție</dt>
            <dd>{order.firstEdition ? editionLabel(order.firstEdition) : '—'}</dd>
          </dl>
        </section>

        <section className="pl-adm__card">
          <h4>Cât</h4>
          <dl className="pl-adm__dl">
            <dt>Plan</dt>
            <dd>{lei(order.planAmount)}</dd>
            <dt>Transport</dt>
            <dd>{order.shippingAmount ? lei(order.shippingAmount) : order.planAmount !== null && order.planAmount !== undefined ? 'gratuit' : '—'}</dd>
            {Boolean(order.discountAmount) && (
              <>
                <dt>Reducere</dt>
                <dd>
                  −{lei(order.discountAmount)} {order.couponCode ? `(${order.couponCode})` : ''}
                </dd>
              </>
            )}
            <dt>Prima plată</dt>
            <dd>
              <strong>{lei(order.amount)}</strong>
            </dd>
            {order.monthlyAmount !== null && order.monthlyAmount !== undefined && (
              <>
                <dt>Plata lunară</dt>
                <dd>{lei(order.monthlyAmount)}</dd>
              </>
            )}
            <dt>Încasat total</dt>
            <dd>
              {lei(paidTotal)} · {payments.length} {payments.length === 1 ? 'plată' : 'plăți'}
            </dd>
          </dl>
        </section>
      </div>

      <section className="pl-adm__card">
        <h4>Plicuri</h4>
        {shipments.length === 0 ? (
          <p className="pl-adm__muted">
            {order.paymentStatus === 'pending' ? 'Comanda nu e plătită încă: plicurile apar la plată.' : 'Niciun plic încă.'}
          </p>
        ) : (
          <div className="pl-adm__table-wrap">
            <table className="pl-adm__table">
              <thead>
                <tr>
                  <th>Nr.</th>
                  <th>Ediția</th>
                  <th>Livrare</th>
                  <th>Stare</th>
                  <th>AWB</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shipments.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <a href={`/admin/collections/shipments/${s.id}`}>{s.sequence}</a>
                    </td>
                    <td>{editionLabel(s.edition)}</td>
                    <td>{DELIVERY_LABEL(s)}</td>
                    <td>
                      <span className={`pl-adm__badge${s.status === 'canceled' ? ' pl-adm__badge--err' : s.status === 'pending' ? '' : ' pl-adm__badge--ok'}`}>
                        {STATUS_LABEL[s.status]}
                      </span>
                    </td>
                    <td>
                      {s.awb ? `${s.awb}${s.dryRun ? ' (simulat)' : ''}` : '—'}
                      {s.awbError && !s.awb && <div className={`pl-adm__result pl-adm__result--${isBlocked(s) ? 'warn' : 'err'}`}>{s.awbError}</div>}
                      {results[s.id] && <div className={`pl-adm__result pl-adm__result--${results[s.id].tone}`}>{results[s.id].text}</div>}
                    </td>
                    <td>
                      <AwbButtons shipment={s} onDone={done(s.id)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {payments.length > 0 && (
        <section className="pl-adm__card">
          <h4>Plăți</h4>
          <div className="pl-adm__table-wrap">
            <table className="pl-adm__table">
              <thead>
                <tr>
                  <th>Nr.</th>
                  <th>Data</th>
                  <th>Suma</th>
                  <th>Tip</th>
                  <th>Factura</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <a href={`/admin/collections/payments/${p.id}`}>{p.sequence ?? '—'}</a>
                    </td>
                    <td>{date(p.paidAt)}</td>
                    <td>
                      {lei(p.amount)}
                      {p.refundedAmount ? <span className="pl-adm__result pl-adm__result--err"> · rambursat {lei(p.refundedAmount)}</span> : null}
                    </td>
                    <td>{p.kind === 'initial' ? 'prima plată' : 'lunară'}</td>
                    <td>
                      <span className={invoiceCell(p).tone ? `pl-adm__result pl-adm__result--${invoiceCell(p).tone}` : undefined}>{invoiceCell(p).text}</span>
                      {invoiceResults[p.id] && (
                        <div className={`pl-adm__result pl-adm__result--${invoiceResults[p.id].ok ? 'ok' : 'err'}`}>{invoiceResults[p.id].text}</div>
                      )}
                    </td>
                    <td>
                      <InvoiceButtons payment={p} onDone={invoiceDone(p.id)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
