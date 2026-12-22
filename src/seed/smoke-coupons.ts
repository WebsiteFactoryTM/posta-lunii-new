/**
 * Test de fum pentru cupoane, doar pe ramura dev și doar cu cheia Stripe de
 * test: creează coduri prin colecție (deci și în Stripe), verifică regulile de
 * pe site, sumele calculate de Stripe pe o sesiune de plată (fără plată) și
 * blocarea condițiilor după creare. La final șterge tot (codurile se
 * dezactivează în Stripe).
 *
 * Rulează: `pnpm payload run src/seed/smoke-coupons.ts`.
 * Cu `SEED=1` creează în plus codurile de test pentru încercări manuale:
 * TEST10, TESTPS10, TESTGRATIS, TESTGRATIST (rămân).
 */
import { getPayload } from 'payload'
import config from '@payload-config'

import type { Coupon, User } from '@/payload-types'
import { findCoupon } from '@/lib/coupons'
import { priceOrder, type DeliveryMethod } from '@/lib/pricing'
import type { ProductLine, VariantKey } from '@/lib/checkout'
import { stripeApi, stripeLivemode } from '@/lib/stripe-api'
import { createCheckoutSession } from '@/lib/stripe-checkout'

const payload = await getPayload({ config })
const host = new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname
if (!host.startsWith('ep-curly-breeze-b1vghpvf')) throw new Error(`Refuz: DATABASE_URL nu e ramura dev (${host}).`)
if (stripeLivemode() || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw new Error('Refuz: cheia Stripe nu e de test.')

const check = (label: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (!ok) process.exitCode = 1
}

const stripe = stripeApi()
const tag = Date.now().toString(36).toUpperCase()
const created: Coupon[] = []
const create = async (data: Partial<Coupon> & Pick<Coupon, 'code' | 'kind'>) => {
  const doc = await payload.create({ collection: 'coupons', overrideAccess: true, data: data as Coupon })
  created.push(doc)
  return doc
}

/** Suma pe care o cere Stripe pentru comanda dată, cu codul dat (sesiune creată și expirată imediat). */
async function stripeTotal(code: string, line: ProductLine, variant: VariantKey, method: DeliveryMethod) {
  const found = await findCoupon(payload, code, { line, variant })
  if (!found.ok) throw new Error(found.error)
  const price = priceOrder({ line, variant, method, discount: found.discount })
  const session = await createCheckoutSession({
    orderId: 900_000_000 + Math.floor(Math.random() * 99_999_999),
    reference: `SMOKE-${tag}`,
    price,
    email: 'smoke-coupon@example.com',
    discount: found.discount,
    ref: {} as never,
    siteUrl: 'http://localhost:3000',
  })
  const full = await stripe.checkout.sessions.retrieve(session.id)
  await stripe.checkout.sessions.expire(session.id)
  return { site: price.dueNow, stripe: (full.amount_total ?? 0) / 100, methods: full.payment_method_types, transport: full.metadata?.transport, shippingDue: price.shippingDue }
}

try {
  // --- creare ---
  const gratis = await create({ code: `smoke gratis ${tag}`.replace(/ /g, '-'), kind: 'free-month', lines: ['posta-lunii', 'posta-secreta'] })
  check('codul se salvează cu majuscule', gratis.code === `SMOKE-GRATIS-${tag}`, gratis.code)
  check('prima lună gratuită: 100%, o dată, doar abonamentul lunar', gratis.percentOff === 100 && gratis.duration === 'once' && JSON.stringify(gratis.variants) === '["anual-recurent"]', gratis)
  check('ID-urile Stripe salvate, cont de test', Boolean(gratis.stripeCouponId && gratis.stripePromotionCodeId) && gratis.livemode === false)

  const gratisT = await create({ code: `SMOKE-GRATIST-${tag}`, kind: 'free-month', includeShipping: true, firstOrderOnly: true, lines: ['posta-lunii'] })
  const ps10 = await create({ code: `SMOKE-PS10-${tag}`, kind: 'amount', amountOff: 10, lines: ['posta-secreta'], variants: ['lunar', 'anual-recurent', 'anual-integral'], maxRedemptions: 5 })
  const p10 = await create({ code: `SMOKE-P10F-${tag}`, kind: 'percent', percentOff: 10, duration: 'forever', includeShipping: true, lines: ['posta-lunii', 'posta-secreta'], variants: ['anual-recurent', 'anual-integral'] })

  // --- obiectele din Stripe ---
  const sc = await stripe.coupons.retrieve(gratis.stripeCouponId!, { expand: ['applies_to'] })
  check('cuponul Stripe: doar produsele de abonament lunar (2)', sc.percent_off === 100 && sc.duration === 'once' && sc.applies_to?.products.length === 2, sc.applies_to?.products.length)
  const scT = await stripe.coupons.retrieve(gratisT.stripeCouponId!, { expand: ['applies_to'] })
  check('cu transport: planul + produsele de transport', (scT.applies_to?.products.length ?? 0) >= 2 && sc.name !== scT.name, { products: scT.applies_to?.products.length, name: scT.name })
  const promoT = await stripe.promotionCodes.retrieve(gratisT.stripePromotionCodeId!)
  check('„doar la prima comandă” ajunge în Stripe', promoT.restrictions.first_time_transaction === true)
  const promo10 = await stripe.promotionCodes.retrieve(ps10.stripePromotionCodeId!)
  check('limita de utilizări ajunge în Stripe', promo10.max_redemptions === 5)

  // --- regulile de pe site ---
  const cases: Array<[string, ProductLine, VariantKey, boolean]> = [
    [gratis.code, 'posta-lunii', 'anual-recurent', true],
    [gratis.code.toLowerCase(), 'posta-secreta', 'anual-recurent', true],
    [gratis.code, 'posta-lunii', 'anual-integral', false],
    [gratis.code, 'posta-lunii', 'lunar', false],
    [gratisT.code, 'posta-secreta', 'anual-recurent', false],
    [ps10.code, 'posta-lunii', 'lunar', false],
    [ps10.code, 'posta-secreta', 'lunar', true],
    [p10.code, 'posta-lunii', 'lunar', false],
    [p10.code, 'posta-secreta', 'anual-integral', true],
    [`NUEXISTA-${tag}`, 'posta-lunii', 'lunar', false],
  ]
  for (const [code, line, variant, expected] of cases) {
    const result = await findCoupon(payload, code, { line, variant })
    check(`${code} ${line}/${variant} → ${expected ? 'acceptat' : 'refuzat'}`, result.ok === expected, result.ok ? undefined : result.error)
  }

  // --- sumele din Stripe = sumele de pe site ---
  const totals: Array<[string, ProductLine, VariantKey, DeliveryMethod, number]> = [
    [gratis.code, 'posta-lunii', 'anual-recurent', 'sameday-easybox', 15],
    [gratis.code, 'posta-lunii', 'anual-recurent', 'sameday-home', 20],
    [p10.code, 'posta-secreta', 'anual-integral', 'sameday-easybox', 756],
    [gratis.code, 'posta-lunii', 'anual-recurent', 'posta-romana', 0],
    [gratisT.code, 'posta-lunii', 'anual-recurent', 'sameday-home', 0],
    [p10.code, 'posta-secreta', 'anual-integral', 'sameday-home', 810],
    [ps10.code, 'posta-secreta', 'lunar', 'posta-international', 65],
  ]
  for (const [code, line, variant, method, expected] of totals) {
    const t = await stripeTotal(code, line, variant, method)
    check(`Stripe cere ${expected} lei: ${code.split('-')[1]} ${line}/${variant}/${method}`, t.site === expected && t.stripe === expected, t)
  }
  const methods = await stripeTotal(gratis.code, 'posta-lunii', 'anual-recurent', 'posta-romana')
  check('pe pagina de plată doar card (fără Klarna)', !methods.methods.includes('klarna') && methods.methods.includes('card'), methods.methods)

  // --- condițiile nu se mai pot schimba din admin ---
  const staff = { id: 0, collection: 'users', email: 'smoke@posta-lunii.test' } as unknown as User & { collection: 'users' }
  const edited = await payload.update({ collection: 'coupons', id: p10.id, overrideAccess: false, user: staff, data: { percentOff: 50, notes: 'notă de test' } })
  check('procentul rămâne neschimbat, nota se salvează', edited.percentOff === 10 && edited.notes === 'notă de test', { percentOff: edited.percentOff })

  // --- cod duplicat ---
  let duplicate = ''
  try {
    await create({ code: gratis.code, kind: 'percent', percentOff: 5 })
  } catch (error) {
    duplicate = error instanceof Error ? error.message : String(error)
  }
  check('codul duplicat e refuzat', /există deja/.test(duplicate), duplicate)

  // --- dezactivare ---
  await payload.update({ collection: 'coupons', id: ps10.id, overrideAccess: true, data: { active: false } })
  const promoOff = await stripe.promotionCodes.retrieve(ps10.stripePromotionCodeId!)
  const refused = await findCoupon(payload, ps10.code, { line: 'posta-secreta', variant: 'lunar' })
  check('dezactivat: inactiv în Stripe și refuzat pe site', promoOff.active === false && !refused.ok)
} catch (error) {
  // Fără asta, `process.exit()` din `finally` ar ascunde excepția.
  check('fără excepții', false, error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  for (const doc of created) {
    await payload.delete({ collection: 'coupons', id: doc.id, overrideAccess: true }).catch(() => undefined)
    if (doc.stripePromotionCodeId) {
      const promo = await stripe.promotionCodes.retrieve(doc.stripePromotionCodeId)
      if (promo.active) console.log(`FAIL codul ${doc.code} a rămas activ în Stripe`)
    }
  }
  console.log(`curățat: ${created.length} cupoane`)
}

if (process.env.SEED === '1') {
  const seeds: Array<Partial<Coupon> & Pick<Coupon, 'code' | 'kind'>> = [
    { code: 'TEST10', kind: 'percent', percentOff: 10, duration: 'once', notes: 'Test: 10% la prima plată, toate planurile.' },
    { code: 'TESTPS10', kind: 'amount', amountOff: 10, lines: ['posta-secreta'], notes: 'Test: 10 lei, doar Poșta Secretă.' },
    { code: 'TESTGRATIS', kind: 'free-month', firstOrderOnly: true, notes: 'Test: prima lună gratuită, transportul se plătește.' },
    { code: 'TESTGRATIST', kind: 'free-month', includeShipping: true, firstOrderOnly: true, notes: 'Test: prima lună gratuită, inclusiv transportul.' },
  ]
  for (const data of seeds) {
    const exists = await payload.count({ collection: 'coupons', where: { code: { equals: data.code } }, overrideAccess: true })
    if (exists.totalDocs) {
      console.log(`există ${data.code}`)
      continue
    }
    await payload.create({ collection: 'coupons', overrideAccess: true, data: data as Coupon })
    console.log(`creat  ${data.code}`)
  }
}

process.exit()
