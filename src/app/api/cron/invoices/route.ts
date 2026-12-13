import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { runInvoiceBacklog } from '@/lib/invoicing'

/** Bugetul cronului (`runInvoiceBacklog`) rămâne sub această limită. */
export const maxDuration = 300

/** Facturile rămase în urmă și emailurile cu factură netrimise (vezi `vercel.json`, F3-5). */
export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const result = await runInvoiceBacklog(payload)
    console.info(`[posta-lunii] cron facturi: ${JSON.stringify(result)}`)
    return Response.json(result)
  } catch (error) {
    console.error('[posta-lunii] cronul de facturi a eșuat', error)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
