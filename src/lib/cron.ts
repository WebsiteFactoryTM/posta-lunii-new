/**
 * Rutele de cron (`/api/cron/*`) le cheamă Vercel cu `Authorization: Bearer
 * <CRON_SECRET>`. Fără secret configurat, rutele refuză orice cerere.
 */
export function isCronRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  return request.headers.get('authorization') === `Bearer ${secret}`
}

export const cronUnauthorized = () => Response.json({ error: 'unauthorized' }, { status: 401 })
