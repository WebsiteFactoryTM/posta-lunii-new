import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { cleanDrafts } from '@/lib/drafts'

export const maxDuration = 300

/** Curățarea de noapte a ciornelor de comandă neplătite (vezi `vercel.json`, F2-11). */
export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const result = await cleanDrafts(payload)
    console.info(`[posta-lunii] ciorne neplătite șterse: ${JSON.stringify(result)}`)
    return Response.json(result)
  } catch (error) {
    console.error('[posta-lunii] curățarea ciornelor a eșuat', error)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
