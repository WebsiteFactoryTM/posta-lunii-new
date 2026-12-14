import { getPayload } from 'payload'
import config from '@payload-config'

import { unsubscribeByToken } from '@/lib/newsletter-preferences'
import { absoluteUrl } from '@/lib/site'

/**
 * Dezabonarea dintr-un clic din clientul de email (RFC 8058): antetele
 * `List-Unsubscribe` + `List-Unsubscribe-Post` din newsletter trimit aici un
 * POST cu `List-Unsubscribe=One-Click`. Gmail și Yahoo o cer pentru emailurile
 * trimise în număr mare. Un GET (cineva deschide adresa în browser) duce la
 * pagina `/dezabonare`, care cere confirmarea, ca scanerele de linkuri să nu
 * dezaboneze pe nimeni.
 */
export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get('t')
  const payload = await getPayload({ config })
  try {
    const result = await unsubscribeByToken(payload, token)
    return new Response(result === 'invalid' ? 'Link invalid.' : 'Te-ai dezabonat de la noutăți.', {
      status: result === 'invalid' ? 404 : 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[posta-lunii] dezabonarea dintr-un clic a eșuat', error)
    return new Response('Eroare. Încearcă din nou.', { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
}

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('t') ?? ''
  return Response.redirect(absoluteUrl(`/dezabonare?${new URLSearchParams({ t: token })}`), 303)
}
