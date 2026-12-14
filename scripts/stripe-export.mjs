/**
 * Exportul Stripe pentru importul comenzilor vechi (F1-6): DOAR CITIRI pe contul
 * live, prin Stripe CLI (fără cheie secretă în fișiere). Scrie JSON-uri într-un
 * dosar din AFARA repo-ului: conțin date personale, iar repo-ul e public.
 *
 *   sessions.json          sesiunile Checkout încheiate, cu produsele (line_items)
 *   subscriptions.json     toate abonamentele
 *   invoices.json          facturile Stripe plătite
 *   invoice-payments.json  plățile facturilor (factura → payment_intent, pentru rambursări)
 *   refunds.json           rambursările
 *   customers.json         doar clienții abonamentelor fără sesiune (create manual)
 *
 * Contul e comun cu Handmade Threads: exportul ia tot, importul păstrează doar
 * produsele Poștei Lunii / Poștei Secrete.
 *
 * Rulează (contextul live activ: `stripe switch context <cont> --live`):
 *   node scripts/stripe-export.mjs <dosar>
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const LIVE_ACCOUNT = 'acct_1T1TmSAQMdKJv5Z8'
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const out = process.argv[2] ? resolve(process.argv[2]) : null
if (!out) {
  console.error('Folosire: node scripts/stripe-export.mjs <dosar în afara repo-ului>')
  process.exit(1)
}
const inside = relative(repo, out)
if (!inside.startsWith('..') && !/^[A-Za-z]:/.test(inside)) {
  console.error('Refuz: dosarul e în repo (public); exportul conține date personale.')
  process.exit(1)
}
mkdirSync(out, { recursive: true })

function cliEntry() {
  const shim = process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules', '@stripe', 'cli', 'bin', 'shim.js')
  if (shim && existsSync(shim)) return [process.execPath, [shim]]
  return ['stripe', []]
}
const [bin, pre] = cliEntry()
const run = (args) => execFileSync(bin, [...pre, ...args], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] })

// `whoami` listează toate conturile autorizate: contează doar rândul „Context” (cel activ).
const context = run(['whoami']).match(/^Context\s+(.*)$/m)?.[1] ?? ''
if (!context.includes(LIVE_ACCOUNT) || /sandbox/.test(context)) {
  console.error(`Refuz: contextul activ nu e contul live ${LIVE_ACCOUNT}. Rulează: stripe switch context ${LIVE_ACCOUNT} --live`)
  process.exit(1)
}

const get = (path, params) => {
  const text = run(['get', path, ...params.flatMap((param) => ['-d', param]), '--live'])
  const obj = JSON.parse(text.slice(text.indexOf('{')))
  if (obj.error) throw new Error(`${path}: ${obj.error.message}`)
  // Rambursările nu au `livemode`; orice obiect din sandbox oprește exportul.
  const docs = obj.object === 'list' ? obj.data : [obj]
  if (docs.some((doc) => doc.livemode === false)) throw new Error(`${path}: obiect din sandbox, nu din live`)
  return obj
}

const all = (path, params = []) => {
  const items = []
  let after = null
  for (;;) {
    const page = get(path, [...params, 'limit=100', ...(after ? [`starting_after=${after}`] : [])])
    items.push(...page.data)
    if (!page.has_more) return items
    after = page.data.at(-1).id
  }
}

const save = (name, data) => {
  writeFileSync(join(out, `${name}.json`), JSON.stringify(data))
  console.log(`${name}: ${data.length}`)
}

const sessions = all('/v1/checkout/sessions', ['status=complete', 'expand[]=data.line_items'])
save('sessions', sessions)
const subscriptions = all('/v1/subscriptions', ['status=all'])
save('subscriptions', subscriptions)
save('invoices', all('/v1/invoices', ['status=paid']))
save('invoice-payments', all('/v1/invoice_payments', ['status=paid']))
save('refunds', all('/v1/refunds'))

// Abonamentele fără sesiune (create manual în Stripe): datele clientului vin de pe client.
const withSession = new Set(sessions.map((session) => session.subscription).filter(Boolean))
const manual = [...new Set(subscriptions.filter((sub) => !withSession.has(sub.id)).map((sub) => sub.customer))]
save('customers', manual.map((id) => get(`/v1/customers/${id}`, [])))

console.log(`Export în ${out}. Șterge dosarul după import: conține date personale.`)
