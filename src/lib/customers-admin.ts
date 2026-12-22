import type { PayloadHandler, PayloadRequest } from 'payload'

import { isStaff } from './access'
import { sendAccountInvite } from './account-invite'

/** Rutele adminului pentru clienți, sub `/api/customers`. Doar pentru utilizatorii adminului. */

const json = (body: unknown, status = 200) => Response.json(body, { status })
const staffOnly =
  (handler: PayloadHandler): PayloadHandler =>
  async (req) => (isStaff(req) ? handler(req) : json({ error: 'Doar din contul de administrare.' }, 403))

function routeId(req: PayloadRequest): number | null {
  const id = Number(req.routeParams?.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

export const customerEndpoints = [
  {
    /** `POST /api/customers/:id/invitatie` — trimite (sau retrimite) emailul „Ai acum un cont pe Poșta Lunii”. */
    path: '/:id/invitatie',
    method: 'post' as const,
    handler: staffOnly(async (req) => {
      const id = routeId(req)
      if (!id) return json({ status: 'not-sent', reason: 'Client inexistent.' }, 400)
      try {
        return json(await sendAccountInvite(req.payload, id))
      } catch (error) {
        req.payload.logger.error({ err: error }, `[posta-lunii] invitația în cont pentru clientul ${id} a eșuat`)
        return json({ status: 'not-sent', reason: 'Invitația nu a putut fi trimisă acum. Încearcă din nou.' }, 500)
      }
    }),
  },
]
