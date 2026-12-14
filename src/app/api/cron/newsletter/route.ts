import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { purgeOldSends, resumeStalledCampaigns } from '@/lib/newsletter-send'

export const maxDuration = 300

/**
 * Plasa de siguranță a newsletterului (F6-4): campaniile rămase „Se trimite”
 * fără nimeni care să lucreze la ele (funcția oprită, pagina din admin
 * închisă) continuă de unde au rămas, fără dubluri. Tot aici se șterge evidența
 * trimiterilor mai veche de 3 ani. Zilnic, vezi `vercel.json`.
 */
export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const results = await resumeStalledCampaigns(payload, 260_000)
    const purged = await purgeOldSends(payload)
    console.info(`[posta-lunii] newsletter (cron): ${JSON.stringify({ results, purged })}`)
    return Response.json({ resumed: results.length, results, purged })
  } catch (error) {
    console.error('[posta-lunii] newsletter (cron): reluarea a eșuat', error)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
