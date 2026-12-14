/**
 * Emailul „Ai acum un cont pe Poșta Lunii” (F4-5), trimis la lansare clienților
 * cu o comandă plătită încă în desfășurare (abonament activ, plicuri de trimis).
 *
 * - Fără `SEND=1` doar numără și arată cui ar pleca (nu scrie nimic).
 * - Cu `SEND=1`: fiecare client e „rezervat” atomic (`login_invite_sent_at`), deci
 *   o a doua rulare nu trimite de două ori; dacă trimiterea eșuează, rezervarea se
 *   anulează și clientul intră la rularea următoare. Un email la ~0,6 s (limita Resend).
 * - Pe altă bază decât ramura dev, `SEND=1` cere și `PRODUCTIE=da` (acordul
 *   proprietarei, la lansare).
 *
 * Rulează: `pnpm payload run src/seed/account-invites.ts` (apoi cu `SEND=1`).
 */
import { getPayload } from 'payload'
import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'

import { customerForLogin } from '@/lib/account-login'
import { accountInviteEmail } from '@/lib/email'
import { emailTestMode } from '@/lib/email-test-mode'
import { notifyCustomer } from '@/lib/notify'
import { siteUrl } from '@/lib/site'

const payload = await getPayload({ config })
const send = process.env.SEND === '1'
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
const dev = host.startsWith('ep-curly-breeze-b1vghpvf')
if (send && !dev && process.env.PRODUCTIE !== 'da') throw new Error(`Refuz: baza nu e ramura dev (${host}). Pentru lansare: SEND=1 PRODUCTIE=da.`)
if (send && !process.env.RESEND_API_KEY) throw new Error('Refuz: fără RESEND_API_KEY emailurile nu pleacă.')
// Invitația se trimite o singură dată pe client: linkul și destinatarul trebuie să fie cele reale din prima.
if (send && !dev) {
  if (!/^https:\/\//.test(siteUrl) || /localhost|vercel\.app/.test(siteUrl)) throw new Error(`Refuz: linkurile din email ar duce la ${siteUrl}. Pune NEXT_PUBLIC_SITE_URL = adresa site-ului.`)
  if (emailTestMode()) throw new Error('Refuz: EMAIL_TEST_INBOX e setată, invitațiile ar ajunge la căsuța de test și clienții ar rămâne marcați ca invitați.')
  if (process.env.CHECKOUT_ONSITE !== '1') throw new Error('Refuz: fără CHECKOUT_ONSITE=1 aici, verifică întâi că /cont e pornit pe site (altfel linkul dă 404), apoi rulează cu CHECKOUT_ONSITE=1.')
}
console.log(`Linkurile din email duc la: ${siteUrl}/cont`)

const rows = (result: unknown) => ((result as { rows?: Record<string, unknown>[] }).rows ?? [])
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Adresele cu o comandă plătită, încă în desfășurare, fără invitație trimisă.
const targets = rows(
  await payload.db.drizzle.execute(sql`
    SELECT DISTINCT lower(o."email") AS "email"
    FROM "orders" o
    LEFT JOIN "customers" c ON lower(c."email") = lower(o."email")
    WHERE o."payment_status" = 'paid' AND coalesce(o."status", 'new') IN ('new', 'active') AND o."email" IS NOT NULL
      AND c."login_invite_sent_at" IS NULL
    ORDER BY 1
  `),
).map((row) => String(row.email))

console.log(`${targets.length} clienți de invitat${send ? '' : ' (simulare: fără SEND=1 nu pleacă nimic)'}`)
if (!send) {
  // Adresele, mascate: ieșirea poate ajunge în loguri.
  const mask = (email: string) => email.replace(/^(.{2}).*@/, '$1…@')
  for (const email of targets.slice(0, 20)) console.log(`  ${mask(email)}`)
  if (targets.length > 20) console.log(`  … și încă ${targets.length - 20}`)
  process.exit(0)
}

let sent = 0
let failed = 0
for (const email of targets) {
  const customer = await customerForLogin(payload, email)
  if (!customer) continue
  const claimed = rows(
    await payload.db.drizzle.execute(sql`
      UPDATE "customers" SET "login_invite_sent_at" = now() WHERE "id" = ${customer.id} AND "login_invite_sent_at" IS NULL RETURNING "id"
    `),
  ).length
  if (!claimed) continue
  const ok = await notifyCustomer(payload, customer.email, accountInviteEmail({ name: customer.name, email: customer.email }), 'invitație cont')
  if (ok) sent++
  else {
    failed++
    await payload.db.drizzle.execute(sql`UPDATE "customers" SET "login_invite_sent_at" = NULL WHERE "id" = ${customer.id}`)
  }
  await wait(600)
}
console.log(`Trimise: ${sent}. Eșuate (se reiau la rularea următoare): ${failed}.`)
process.exit(failed ? 1 : 0)
