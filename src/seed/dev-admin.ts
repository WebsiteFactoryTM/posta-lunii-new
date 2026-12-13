/**
 * Utilizator de admin pentru verificări locale, doar pe ramura dev a bazei:
 * ramura e o copie a producției, deci conturile reale nu se folosesc la teste.
 * Parola se generează aici și se scrie doar în `.env.local` (ignorat de git),
 * ca `DEV_ADMIN_EMAIL` / `DEV_ADMIN_PASSWORD`.
 *
 * Creează sau resetează: `pnpm payload run src/seed/dev-admin.ts`
 * Șterge:               `REMOVE=1 pnpm payload run src/seed/dev-admin.ts`
 */
import { randomBytes } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import { getPayload } from 'payload'
import config from '@payload-config'

const EMAIL = 'dev-admin@posta-lunii.test'
const ENV_FILE = '.env.local'

const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)

const payload = await getPayload({ config })
const existing = await payload.find({ collection: 'users', where: { email: { equals: EMAIL } }, limit: 1, depth: 0, overrideAccess: true })

function setEnv(values: Record<string, string | null>) {
  let text = readFileSync(ENV_FILE, 'utf8')
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*\\r?\\n?`, 'm')
    text = text.replace(line, '')
    if (value !== null) text = `${text.replace(/\s*$/, '\n')}${key}=${value}\n`
  }
  writeFileSync(ENV_FILE, text)
}

if (process.env.REMOVE === '1') {
  for (const user of existing.docs) await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
  setEnv({ DEV_ADMIN_EMAIL: null, DEV_ADMIN_PASSWORD: null })
  console.log(`șters: ${existing.docs.length} utilizator(i) ${EMAIL}`)
  process.exit()
}

const password = randomBytes(18).toString('base64url')
if (existing.docs[0]) {
  await payload.update({ collection: 'users', id: existing.docs[0].id, data: { password, loginAttempts: 0, lockUntil: null }, overrideAccess: true })
} else {
  await payload.create({ collection: 'users', data: { email: EMAIL, password, name: 'Admin de test (dev)' }, overrideAccess: true })
}
setEnv({ DEV_ADMIN_EMAIL: EMAIL, DEV_ADMIN_PASSWORD: password })
console.log(`gata: ${EMAIL} (parola e în ${ENV_FILE}, ca DEV_ADMIN_PASSWORD)`)
process.exit()
