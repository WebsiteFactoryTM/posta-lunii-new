import { getPayload } from 'payload'
import config from '@payload-config'

import { ownedPayment } from '@/lib/account'
import { accountEnabled, currentCustomer } from '@/lib/account-session'
import { smartbillInvoicePdf } from '@/lib/smartbill'

/**
 * Factura unei plăți, ca PDF (F4-2): doar pentru clientul conectat, doar pentru
 * plățile comenzilor lui și doar pentru facturile emise de site (nu simulări).
 * PDF-ul vine direct de la SmartBill; nu îl păstrăm nicăieri.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!accountEnabled()) return new Response('Not found', { status: 404 })
  const customer = await currentCustomer()
  if (!customer) return Response.redirect(new URL('/cont', request.url), 303)

  const { id } = await params
  const payload = await getPayload({ config })
  const owned = await ownedPayment(payload, customer, Number(id))
  const invoice = owned?.payment.invoice
  if (!owned || owned.payment.invoiceStatus !== 'issued' || !invoice?.series || !invoice.number || invoice.dryRun) {
    return new Response('Factura nu a fost găsită.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' } })
  }

  try {
    const pdf = await smartbillInvoicePdf(invoice.series, invoice.number)
    return new Response(Buffer.from(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="Factura-${invoice.series}-${invoice.number}.pdf"`,
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex',
      },
    })
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] cont: PDF-ul facturii ${invoice.series} ${invoice.number} nu a putut fi descărcat`)
    return new Response('Factura nu poate fi descărcată acum. Încearcă din nou peste câteva minute sau scrie-ne și ți-o trimitem pe email.', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
    })
  }
}
