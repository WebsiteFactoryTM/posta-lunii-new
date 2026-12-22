/**
 * Pregătește SANDBOX-ul Stripe pentru dezvoltare (F0-2 / F2-1): aceleași produse
 * și prețuri ca în live, plus transportul (Sameday la adresă 20 lei, Sameday la
 * easybox 15 lei, internațional 15 lei, lunar și unic). Easybox-ul are prețuri
 * proprii în același produs „Transport Sameday”, ca un cupon cu transport inclus
 * să le acopere pe amândouă. Idempotent: prețurile au
 * `lookup_key`, iar ce există deja nu se recreează. La final scrie ID-urile în
 * `.env.local` (`STRIPE_PRICE_*`).
 *
 * Refuză să ruleze dacă contextul activ al Stripe CLI nu e sandbox-ul și oprește
 * totul dacă vreun obiect creat are `livemode: true`. Nu primește niciodată `--live`.
 *
 * Rulează: `node scripts/stripe-sandbox-setup.mjs` (după `stripe switch context <sandbox>`).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SANDBOX = process.env.STRIPE_SANDBOX_ACCOUNT || 'acct_1T1TmdPSqLUFYdyX'

// Shim-ul npm al CLI-ului, chemat direct prin Node: argumentele nu trec prin shell.
function cliEntry() {
  const npmDir = process.env.APPDATA ? join(process.env.APPDATA, 'npm') : null
  const shim = npmDir && join(npmDir, 'node_modules', '@stripe', 'cli', 'bin', 'shim.js')
  if (shim && existsSync(shim)) return [process.execPath, [shim]]
  return ['stripe', []]
}
const [bin, pre] = cliEntry()
const run = (args) => execFileSync(bin, [...pre, ...args], { encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] })
const api = (args) => {
  if (args.includes('--live')) throw new Error('Refuz: --live')
  const out = run(args)
  const obj = JSON.parse(out.slice(out.indexOf('{')))
  if (obj.error) throw new Error(`${args.slice(0, 2).join(' ')}: ${obj.error.message}`)
  const docs = obj.object === 'list' ? obj.data : [obj]
  if (docs.some((d) => d.livemode === true)) throw new Error('OPRIT: un obiect are livemode=true — contextul nu e sandbox-ul.')
  return obj
}

const who = run(['whoami'])
if (!who.includes(SANDBOX) || !/Context\s+.*sandbox/.test(who)) {
  console.error(`Refuz: contextul activ nu e sandbox-ul ${SANDBOX}. Rulează: stripe switch context ${SANDBOX}`)
  process.exit(1)
}

const PRODUCTS = [
  { key: 'pl_lunar', env: 'STRIPE_PRICE_PL_LUNAR', name: 'Poșta Lunii - un plic', meta: { cod_produs: 'posta_lunii_un_plic' }, amount: 60 },
  { key: 'pl_recurent', env: 'STRIPE_PRICE_PL_RECURENT', name: 'Poșta Lunii - abonament', meta: { cod_produs: 'posta_lunii_abonament' }, amount: 55, monthly: true },
  { key: 'pl_integral', env: 'STRIPE_PRICE_PL_INTEGRAL', name: 'Poșta Lunii - abonament 12 luni', meta: { cod_produs: 'posta_lunii_12_luni' }, amount: 660 },
  { key: 'ps_o_luna', env: 'STRIPE_PRICE_PS_O_LUNA', name: 'Poșta Secretă - un plic', meta: { cod_produs: 'posta_secreta_un_plic', linie: 'posta-secreta' }, amount: 60 },
  { key: 'ps_lunar', env: 'STRIPE_PRICE_PS_LUNAR', name: 'Poșta Secretă - abonament', meta: { cod_produs: 'posta_secreta_abonament', linie: 'posta-secreta' }, amount: 55, monthly: true },
  { key: 'ps_integral', env: 'STRIPE_PRICE_PS_INTEGRAL', name: 'Poșta Secretă - abonament 12 luni', meta: { cod_produs: 'posta_secreta_12_luni', linie: 'posta-secreta' }, amount: 660 },
]
const TRANSPORT = [
  { product: 'Transport Sameday', meta: { cod_produs: 'transport_sameday', tip: 'transport' }, amount: 20, prices: [
    { key: 'transport_sameday_lunar', env: 'STRIPE_PRICE_TRANSPORT_SAMEDAY_LUNAR', monthly: true },
    { key: 'transport_sameday_unic', env: 'STRIPE_PRICE_TRANSPORT_SAMEDAY_UNIC' },
    { key: 'transport_easybox_lunar', env: 'STRIPE_PRICE_TRANSPORT_EASYBOX_LUNAR', monthly: true, amount: 15, label: 'Transport Sameday easybox' },
    { key: 'transport_easybox_unic', env: 'STRIPE_PRICE_TRANSPORT_EASYBOX_UNIC', amount: 15, label: 'Transport Sameday easybox' },
  ] },
  { product: 'Transport internațional', meta: { cod_produs: 'transport_international', tip: 'transport' }, amount: 15, prices: [
    { key: 'transport_intl_lunar', env: 'STRIPE_PRICE_TRANSPORT_INTL_LUNAR', monthly: true },
    { key: 'transport_intl_unic', env: 'STRIPE_PRICE_TRANSPORT_INTL_UNIC' },
  ] },
]

const metaFlags = (meta) => Object.entries(meta).flatMap(([k, v]) => ['-d', `metadata[${k}]=${v}`])

function existingPrice(key) {
  const list = api(['prices', 'list', '--lookup-keys', key, '--limit', '1'])
  return list.data[0] ?? null
}

function createProduct(name, meta) {
  return api(['products', 'create', '--name', name, ...metaFlags(meta)])
}

function ensurePrice({ key, productId, amount, monthly, nickname }) {
  const found = existingPrice(key)
  if (found) return { price: found, created: false }
  const price = api([
    'prices', 'create',
    '--product', productId,
    '--currency', 'ron',
    '--unit-amount', String(Math.round(amount * 100)),
    '--lookup-key', key,
    '--nickname', nickname,
    ...(monthly ? ['--recurring[interval]=month'] : []),
  ])
  return { price, created: true }
}

const env = {}

for (const p of PRODUCTS) {
  let found = existingPrice(p.key)
  let productId = found?.product
  if (!found) productId = createProduct(p.name, p.meta).id
  const { price, created } = found ? { price: found, created: false } : ensurePrice({ key: p.key, productId, amount: p.amount, monthly: p.monthly, nickname: p.name })
  env[p.env] = price.id
  console.log(`${created ? 'creat ' : 'există'} ${p.env} = ${price.id} (${p.amount} lei${p.monthly ? '/lună' : ''})`)
}

for (const t of TRANSPORT) {
  let productId = null
  for (const pr of t.prices) {
    const found = existingPrice(pr.key)
    if (found) productId = found.product
  }
  if (!productId) productId = createProduct(t.product, t.meta).id
  for (const pr of t.prices) {
    const amount = pr.amount ?? t.amount
    const { price, created } = ensurePrice({ key: pr.key, productId, amount, monthly: pr.monthly, nickname: `${pr.label ?? t.product}${pr.monthly ? ' (lunar)' : ' (pe plic)'}` })
    if (price.unit_amount !== Math.round(amount * 100)) throw new Error(`${pr.key}: ${price.unit_amount / 100} lei în Stripe, ${amount} lei așteptat`)
    env[pr.env] = price.id
    console.log(`${created ? 'creat ' : 'există'} ${pr.env} = ${price.id} (${amount} lei${pr.monthly ? '/lună' : ' × plicuri'})`)
  }
}

// Codurile de reducere se creează din admin (colecția Cupoane), nu de aici: site-ul le caută în baza de date.

// ID-urile în .env.local (doar ID-uri de prețuri din sandbox, nu chei).
const envFile = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '.env.local')
let text = readFileSync(envFile, 'utf8')
for (const [key, value] of Object.entries(env)) {
  text = text.replace(new RegExp(`^${key}=.*\\r?\\n?`, 'm'), '')
  text = `${text.replace(/\s*$/, '\n')}${key}=${value}\n`
}
writeFileSync(envFile, text)
console.log(`\n${Object.keys(env).length} ID-uri scrise în .env.local`)
