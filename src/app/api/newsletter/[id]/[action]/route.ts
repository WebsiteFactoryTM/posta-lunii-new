import { after } from 'next/server'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'

import {
  campaignProgress,
  countRecipients,
  pauseCampaign,
  processCampaign,
  resumeCampaign,
  sendTestEmail,
  startCampaign,
} from '@/lib/newsletter-send'
import type { Campaign } from '@/payload-types'

/**
 * Acțiunile panoului unei campanii (F6), doar pentru utilizatorii adminului:
 * - `GET  /api/newsletter/:id/stare`       — cifrele trimiterii (panoul le cere des cât timp se trimite);
 * - `GET  /api/newsletter/:id/destinatari` — câți clienți abonați se potrivesc filtrelor salvate;
 * - `POST /api/newsletter/:id/proba`       — emailul de probă, la adresa adminului conectat;
 * - `POST /api/newsletter/:id/trimite`     — fixează destinatarii și pornește trimiterea;
 * - `POST /api/newsletter/:id/opreste` / `reia` / `continua` — oprire, reluare, reluarea unei trimiteri rămase fără trimițător.
 *
 * O rută Next (nu un endpoint Payload) ca să poată avea `maxDuration`: trimiterea
 * rulează după răspuns (`after()`), cât permite funcția; ce rămâne se reia din
 * panou sau din cronul zilnic, fără dubluri (`lib/newsletter-send.ts`).
 */
export const maxDuration = 300

/** Bugetul trimiterii dintr-o cerere: sub `maxDuration`, cu rezervă pentru încheiere. */
const SEND_BUDGET_MS = 270_000

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

type Context = { params: Promise<{ id: string; action: string }> }

async function staff(request: Request): Promise<{ payload: Payload; email: string } | Response> {
  // Cererile care schimbă ceva vin doar din admin (același site), nu din alte pagini.
  const origin = request.headers.get('origin')
  if (request.method !== 'GET' && origin && origin !== new URL(request.url).origin) return json({ error: 'Cerere refuzată.' }, 403)
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (user?.collection !== 'users') return json({ error: 'Doar din contul de administrare.' }, 403)
  return { payload, email: String(user.email ?? '') }
}

function sendInBackground(id: number) {
  after(async () => {
    const payload = await getPayload({ config })
    try {
      const result = await processCampaign(payload, id, { budgetMs: SEND_BUDGET_MS })
      console.info(`[posta-lunii] newsletter ${id}: ${JSON.stringify(result)}`)
    } catch (error) {
      console.error(`[posta-lunii] newsletter ${id}: trimiterea s-a oprit cu o eroare`, error)
    }
  })
}

async function campaignId(context: Context) {
  const { id } = await context.params
  const value = Number(id)
  return Number.isInteger(value) && value > 0 ? value : null
}

export async function GET(request: Request, context: Context) {
  const auth = await staff(request)
  if (auth instanceof Response) return auth
  const id = await campaignId(context)
  if (!id) return json({ error: 'Campanie inexistentă.' }, 404)
  const { action } = await context.params

  if (action === 'stare') return json(await campaignProgress(auth.payload, id))
  if (action === 'destinatari') {
    const campaign = (await auth.payload.findByID({ collection: 'campaigns', id, depth: 0, overrideAccess: true, disableErrors: true })) as Campaign | null
    if (!campaign) return json({ error: 'Campanie inexistentă.' }, 404)
    return json({ count: await countRecipients(auth.payload, campaign.segment) })
  }
  return json({ error: 'Acțiune necunoscută.' }, 404)
}

export async function POST(request: Request, context: Context) {
  const auth = await staff(request)
  if (auth instanceof Response) return auth
  const id = await campaignId(context)
  if (!id) return json({ error: 'Campanie inexistentă.' }, 404)
  const { action } = await context.params
  const { payload } = auth

  try {
    switch (action) {
      case 'proba': {
        if (!auth.email) return json({ error: 'Contul tău de admin nu are email.' }, 400)
        const result = await sendTestEmail(payload, id, auth.email)
        return result.ok ? json(result) : json(result, 400)
      }
      case 'trimite': {
        const started = await startCampaign(payload, id, auth.email)
        if (!started.ok) return json(started, 400)
        sendInBackground(id)
        return json({ ok: true, total: started.total })
      }
      case 'opreste':
        return (await pauseCampaign(payload, id)) ? json({ ok: true }) : json({ ok: false, error: 'Campania nu se trimite acum.' }, 400)
      case 'reia':
        if (!(await resumeCampaign(payload, id))) return json({ ok: false, error: 'Campania nu e oprită.' }, 400)
        sendInBackground(id)
        return json({ ok: true })
      case 'continua': {
        const progress = await campaignProgress(payload, id)
        if (!progress.stalled) return json({ ok: false, error: progress.working ? 'Se trimite deja.' : 'Nu e nimic de reluat.' }, 400)
        sendInBackground(id)
        return json({ ok: true })
      }
      default:
        return json({ error: 'Acțiune necunoscută.' }, 404)
    }
  } catch (error) {
    console.error(`[posta-lunii] newsletter ${id}: acțiunea „${action}” a eșuat`, error)
    return json({ ok: false, error: 'Serverul nu a putut face acțiunea. Reîncarcă pagina și încearcă din nou.' }, 500)
  }
}
