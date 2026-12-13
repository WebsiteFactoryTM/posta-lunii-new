import { getPayload } from 'payload'
import config from '@payload-config'

import { cronUnauthorized, isCronRequest } from '@/lib/cron'
import { syncLockers } from '@/lib/lockers'
import { notifyAdmin } from '@/lib/notify'

/** Sincronizarea de noapte a easybox-urilor Sameday (vezi `vercel.json`). */
export const maxDuration = 300

export async function GET(request: Request) {
  if (!isCronRequest(request)) return cronUnauthorized()
  const payload = await getPayload({ config })
  try {
    const result = await syncLockers(payload)
    console.info(`[posta-lunii] easybox-uri sincronizate: ${JSON.stringify(result)}`)
    return Response.json(result)
  } catch (error) {
    console.error('[posta-lunii] sincronizarea easybox-urilor a eșuat', error)
    // Lista rămâne cea de ieri; adminul află, ca să nu treacă neobservat zile la rând.
    await notifyAdmin(payload, {
      title: 'Sincronizarea easybox-urilor a eșuat',
      intro: 'Lista de easybox-uri din pagina de comandă a rămas cea de la ultima sincronizare reușită. Se reîncearcă la noapte.',
      rows: [['Eroarea', error instanceof Error ? error.message : String(error)]],
    }).catch(() => undefined)
    return Response.json({ error: String(error) }, { status: 500 })
  }
}
