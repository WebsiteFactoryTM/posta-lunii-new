import type { PayloadHandler, PayloadRequest } from 'payload'

import type { Payment } from '@/payload-types'

import { issueInvoice, recordExistingInvoice } from './invoicing'
import { smartbillInvoicePdf } from './smartbill'

/**
 * Rutele adminului pentru facturi (F3-3), sub `/api/payments`. Doar pentru
 * utilizatorii adminului. PDF-ul pentru client vine odată cu contul (F4).
 */

const json = (body: unknown, status = 200) => Response.json(body, { status })
const isStaff = (req: PayloadRequest) => req.user?.collection === 'users'
const staffOnly =
  (handler: PayloadHandler): PayloadHandler =>
  async (req) => (isStaff(req) ? handler(req) : json({ error: 'Doar din contul de administrare.' }, 403))

function routeId(req: PayloadRequest): number | null {
  const id = Number(req.routeParams?.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

export const paymentEndpoints = [
  {
    /** `POST /api/payments/:id/factura` — emite factura acum. `{ "force": true }` și pentru „de verificat”. */
    path: '/:id/factura',
    method: 'post' as const,
    handler: staffOnly(async (req) => {
      const id = routeId(req)
      if (!id) return json({ error: 'Plată inexistentă.' }, 400)
      const body = (typeof req.json === 'function' ? await req.json().catch(() => ({})) : {}) as { force?: unknown }
      try {
        return json(await issueInvoice(req.payload, id, { manual: true, force: body.force === true }))
      } catch (error) {
        return json({ status: 'error', error: error instanceof Error ? error.message : String(error) }, 500)
      }
    }),
  },
  {
    /** `POST /api/payments/:id/factura-existenta` `{ series, number }` — factura există deja în SmartBill: se trece pe plată. */
    path: '/:id/factura-existenta',
    method: 'post' as const,
    handler: staffOnly(async (req) => {
      const id = routeId(req)
      if (!id) return json({ error: 'Plată inexistentă.' }, 400)
      const body = (typeof req.json === 'function' ? await req.json().catch(() => ({})) : {}) as { series?: unknown; number?: unknown }
      if (typeof body.series !== 'string' || typeof body.number !== 'string') return json({ status: 'not-started', reason: 'Lipsesc seria și numărul.' }, 400)
      try {
        return json(await recordExistingInvoice(req.payload, id, body.series, body.number))
      } catch (error) {
        return json({ status: 'error', error: error instanceof Error ? error.message : String(error) }, 500)
      }
    }),
  },
  {
    /** `GET /api/payments/:id/factura.pdf` — PDF-ul facturii, cerut de la SmartBill (nu se stochează, D-14). */
    path: '/:id/factura.pdf',
    method: 'get' as const,
    handler: staffOnly(async (req) => {
      const id = routeId(req)
      if (!id) return json({ error: 'Plată inexistentă.' }, 400)
      const payment = (await req.payload.findByID({ collection: 'payments', id, depth: 0, overrideAccess: true, disableErrors: true })) as Payment | null
      const series = payment?.invoice?.series
      const number = payment?.invoice?.number
      if (payment?.invoiceStatus !== 'issued' || !series || !number) return json({ error: 'Plata nu are factură emisă.' }, 404)
      if (payment.invoice?.dryRun) return json({ error: `Factura ${series} ${number} e simulată (SMARTBILL_DRY_RUN=1) și nu are PDF.` }, 404)
      try {
        const pdf = await smartbillInvoicePdf(series, number)
        return new Response(Buffer.from(pdf), {
          headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Factura-${series}-${number}.pdf"`, 'Cache-Control': 'private, no-store' },
        })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : 'PDF-ul nu a putut fi descărcat.' }, 502)
      }
    }),
  },
]
