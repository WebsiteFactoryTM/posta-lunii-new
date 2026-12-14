/**
 * Configurația portalului Stripe folosită de cont (F4-4) pentru „Schimbă cardul”:
 * DOAR actualizarea cardului. Anularea, schimbarea planului, datele și istoricul
 * facturilor rămân oprite în portal: le face clientul din contul de pe site, unde
 * se aplică regulile abonamentului (12 plăți, prelungire, emailuri).
 *
 * Idempotent: configurația are `metadata.posta_lunii = card-update`; dacă există,
 * doar se actualizează. La final scrie ID-ul în `.env.local`
 * (`STRIPE_PORTAL_CONFIGURATION`, un ID, nu o cheie).
 *
 * Implicit rulează doar pe SANDBOX (contextul activ al Stripe CLI) și se oprește
 * dacă vreun obiect are `livemode: true`. Pentru live (F5-1, cu acordul
 * proprietarei): `LIVE=da`, după `stripe switch context <cont live>`; atunci
 * fiecare obiect trebuie să fie `livemode: true`, iar ID-ul doar se afișează
 * (merge în `STRIPE_PORTAL_CONFIGURATION` din Vercel, producție).
 *
 * Rulează: `node scripts/stripe-portal-setup.mjs` (după `stripe switch context <sandbox>`).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SANDBOX = process.env.STRIPE_SANDBOX_ACCOUNT || 'acct_1T1TmdPSqLUFYdyX'
const LIVE_ACCOUNT = 'acct_1T1TmSAQMdKJv5Z8'
const LIVE = process.env.LIVE === 'da'
const MARK = 'card-update'

function cliEntry() {
  const npmDir = process.env.APPDATA ? join(process.env.APPDATA, 'npm') : null
  const shim = npmDir && join(npmDir, 'node_modules', '@stripe', 'cli', 'bin', 'shim.js')
  if (shim && existsSync(shim)) return [process.execPath, [shim]]
  return ['stripe', []]
}
const [bin, pre] = cliEntry()
const run = (args) => execFileSync(bin, [...pre, ...args], { encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] })
const api = (args) => {
  const out = run(LIVE ? [...args, '--live'] : args)
  const obj = JSON.parse(out.slice(out.indexOf('{')))
  if (obj.error) throw new Error(`${args.slice(0, 2).join(' ')}: ${obj.error.message}`)
  const docs = obj.object === 'list' ? obj.data : [obj]
  if (docs.some((d) => d.livemode !== LIVE)) throw new Error(`OPRIT: un obiect are livemode=${!LIVE} — contextul nu e cel cerut.`)
  return obj
}

// `whoami` listează toate conturile autorizate: contează doar rândul „Context” (cel activ).
const context = run(['whoami']).match(/^Context\s+(.*)$/m)?.[1] ?? ''
const account = LIVE ? LIVE_ACCOUNT : SANDBOX
if (!context.includes(account) || LIVE === /sandbox/.test(context)) {
  console.error(`Refuz: contextul activ nu e ${LIVE ? 'contul live' : 'sandbox-ul'} ${account}. Rulează: stripe switch context ${account}`)
  process.exit(1)
}

const settings = [
  '-d', 'business_profile[headline]=Poșta Lunii — schimbă cardul pentru abonament',
  '-d', 'features[payment_method_update][enabled]=true',
  '-d', 'features[invoice_history][enabled]=false',
  '-d', 'features[customer_update][enabled]=false',
  '-d', 'features[subscription_cancel][enabled]=false',
  '-d', 'features[subscription_update][enabled]=false',
  '-d', `metadata[posta_lunii]=${MARK}`,
]

const list = api(['get', '/v1/billing_portal/configurations', '-d', 'limit=100', '-d', 'active=true'])
const existing = list.data.find((config) => config.metadata?.posta_lunii === MARK)
const config = existing
  ? api(['post', `/v1/billing_portal/configurations/${existing.id}`, ...settings])
  : api(['post', '/v1/billing_portal/configurations', ...settings])
console.log(`${existing ? 'Actualizată' : 'Creată'}: ${config.id} (doar schimbarea cardului)`)

if (LIVE) {
  console.log(`Pentru producție (Vercel): STRIPE_PORTAL_CONFIGURATION=${config.id}`)
  process.exit(0)
}

const envFile = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '.env.local')
let text = readFileSync(envFile, 'utf8')
text = text.replace(/^STRIPE_PORTAL_CONFIGURATION=.*\r?\n?/m, '')
writeFileSync(envFile, `${text.replace(/\s*$/, '\n')}STRIPE_PORTAL_CONFIGURATION=${config.id}\n`)
console.log('STRIPE_PORTAL_CONFIGURATION scris în .env.local')
