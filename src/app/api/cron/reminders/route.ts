import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { runIntegralReminders } from '@/lib/renewal'

/**
 * Reamintirea dinaintea ultimului plic, pentru abonamentele plătite integral
 * (F4-6). La abonamentul lunar, reamintirea pleacă din webhook, la plata
 * penultimă. Zilnic, vezi `vercel.json`.
 */
export const maxDuration = 300

export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const result = await runIntegralReminders(payload)
    console.info(`[posta-lunii] reamintiri integral: ${JSON.stringify(result)}`)
    return Response.json(result)
  } catch (error) {
    console.error('[posta-lunii] reamintirile au eșuat', error)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
