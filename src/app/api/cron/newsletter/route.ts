import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { refreshCustomerTypesSafely } from '@/lib/customer-type'
import { purgeOldSends, resumeStalledCampaigns } from '@/lib/newsletter-send'

export const maxDuration = 300

/**
 * Plasa de siguranță a newsletterului (F6-4): campaniile rămase „Se trimite”
 * fără nimeni care să lucreze la ele (funcția oprită, pagina din admin
 * închisă) continuă de unde au rămas, fără dubluri. Tot aici se șterge evidența
 * trimiterilor mai veche de 3 ani și se recalculează tipul tuturor clienților
 * (Abonat / Neabonat): un abonament integral se încheie când pleacă ultimul plic,
 * iar o corectură făcută de mână pe o comandă ajunge aici pe client. Zilnic, vezi `vercel.json`.
 */
export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const customerTypes = await refreshCustomerTypesSafely(payload)
    const results = await resumeStalledCampaigns(payload, 250_000)
    const purged = await purgeOldSends(payload)
    console.info(`[posta-lunii] newsletter (cron): ${JSON.stringify({ customerTypes, results, purged })}`)
    return Response.json({ customerTypes, resumed: results.length, results, purged })
  } catch (error) {
    console.error('[posta-lunii] newsletter (cron): reluarea a eșuat', error)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
