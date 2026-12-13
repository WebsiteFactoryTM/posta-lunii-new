/**
 * Test de fum pentru curățarea ciornelor (F2-11), doar pe ramura dev: o ciornă
 * goală (se șterge), o ciornă cu plată (rămâne, cu avertisment) și o comandă
 * plătită (nu se atinge). Rulează: `pnpm payload run src/seed/smoke-drafts.ts`.
 */
import { getPayload } from 'payload'
import config from '@payload-config'

import { cleanDrafts, DRAFT_MAX_AGE_DAYS } from '@/lib/drafts'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

// Testul „mută ceasul” cu 8 zile înainte: orice altă ciornă de pe site ar fi ștearsă și ea, deci refuză dacă există.
const others = await payload.count({ collection: 'orders', where: { and: [{ paymentStatus: { equals: 'pending' } }, { source: { equals: 'site' } }] }, overrideAccess: true })
if (others.totalDocs) throw new Error(`Refuz: în baza dev există deja ${others.totalDocs} ciorne de pe site.`)

const tag = `SMOKE-DRAFT-${Date.now()}`
const base = { source: 'site' as const, productLine: 'posta-lunii' as const, variant: 'lunar' as const, email: 'smoke-draft@example.com', name: 'Test Ciornă' }
const empty = await payload.create({ collection: 'orders', overrideAccess: true, data: { ...base, reference: `${tag}-A`, paymentStatus: 'pending' } })
const withPayment = await payload.create({ collection: 'orders', overrideAccess: true, data: { ...base, reference: `${tag}-B`, paymentStatus: 'pending' } })
const paid = await payload.create({ collection: 'orders', overrideAccess: true, data: { ...base, reference: `${tag}-C`, paymentStatus: 'paid' } })
await payload.create({
  collection: 'payments',
  overrideAccess: true,
  data: { order: withPayment.id, kind: 'initial', amount: 60, paidAt: new Date().toISOString(), stripeKey: `pi_${tag}` },
})

try {
  const fresh = await cleanDrafts(payload)
  check('ciornele noi nu se ating', fresh.deleted === 0 && fresh.kept.length === 0, fresh)

  const later = new Date(Date.now() + (DRAFT_MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000)
  const result = await cleanDrafts(payload, later)
  const exists = async (id: number) => Boolean(await payload.findByID({ collection: 'orders', id, depth: 0, overrideAccess: true, disableErrors: true }))
  check('după 8 zile: ciorna goală ștearsă', result.deleted === 1 && !(await exists(empty.id)), result)
  check('ciorna cu plată păstrată (și semnalată)', (await exists(withPayment.id)) && result.kept.includes(`${tag}-B`))
  check('comanda plătită neatinsă', await exists(paid.id))
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția.
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  await payload.delete({ collection: 'payments', where: { order: { equals: withPayment.id } }, overrideAccess: true })
  for (const id of [empty.id, withPayment.id, paid.id]) await payload.delete({ collection: 'orders', where: { id: { equals: id } }, overrideAccess: true })
  const left = await payload.count({ collection: 'orders', where: { reference: { like: tag } }, overrideAccess: true })
  console.log(`curățat; rămase: ${left.totalDocs}`)
  process.exit()
}
