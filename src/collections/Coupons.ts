import { APIError, type CollectionConfig, type FieldAccess } from 'payload'

import { staffOnly } from '@/lib/access'
import { COUPON_CODE_RE, CouponStripeError, createStripeCoupon, normalizeCouponCode, setStripeCouponActive, type CouponTerms } from '@/lib/coupons'

/**
 * Cupoanele: codurile de reducere de pe pagina de comandă. Se creează aici și,
 * la salvare, se creează și în Stripe (vezi `src/lib/coupons.ts`).
 *
 * Stripe nu permite schimbarea unui cupon după creare, deci condițiile devin
 * needitabile după salvare. Se pot schimba doar „Activ” și nota internă.
 */

/** Condițiile se completează doar la creare. */
const onlyOnCreate: FieldAccess = ({ doc }) => !doc?.stripePromotionCodeId

const TERM = { access: { update: onlyOnCreate } }

export const Coupons: CollectionConfig = {
  slug: 'coupons',
  labels: { singular: 'Cupon', plural: 'Cupoane' },
  admin: {
    useAsTitle: 'code',
    group: 'Comenzi',
    defaultColumns: ['code', 'kind', 'includeShipping', 'lines', 'active', 'expiresAt', 'createdAt'],
    description:
      'Codurile de reducere de pe pagina de comandă. La salvare, codul se creează și în Stripe. După creare, condițiile nu se mai pot schimba (Stripe nu permite): poți doar dezactiva codul și crea altul.',
  },
  defaultSort: '-createdAt',
  access: { read: staffOnly, create: staffOnly, update: staffOnly, delete: staffOnly },
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (!data) return data
        if (typeof data.code === 'string') data.code = normalizeCouponCode(data.code)
        if (data.kind === 'free-month') {
          data.percentOff = 100
          data.amountOff = null
          data.duration = 'once'
          data.variants = ['anual-recurent']
        } else if (data.kind === 'percent') {
          data.amountOff = null
        } else if (data.kind === 'amount') {
          data.percentOff = null
        }
        return data
      },
    ],
    beforeChange: [
      async ({ data, operation, req }) => {
        if (operation !== 'create') return data
        const existing = await req.payload.find({ collection: 'coupons', where: { code: { equals: data.code } }, limit: 1, depth: 0, overrideAccess: true, req })
        if (existing.totalDocs) throw new APIError(`Codul ${data.code} există deja.`, 400, undefined, true)
        try {
          return { ...data, ...(await createStripeCoupon(data as CouponTerms)) }
        } catch (error) {
          if (error instanceof CouponStripeError) throw new APIError(error.message, 400, undefined, true)
          throw error
        }
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || Boolean(previousDoc?.active) === Boolean(doc.active)) return doc
        try {
          const result = await setStripeCouponActive(doc, Boolean(doc.active))
          req.payload.logger.info(`[posta-lunii] cuponul ${doc.code} ${doc.active ? 'activat' : 'dezactivat'} (Stripe: ${result})`)
        } catch (error) {
          throw new APIError(error instanceof Error ? error.message : String(error), 400, undefined, true)
        }
        return doc
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        if (!doc.active) return
        try {
          await setStripeCouponActive(doc, false)
        } catch (error) {
          req.payload.logger.error({ err: error }, `[posta-lunii] cuponul ${doc.code} a fost șters, dar codul nu a putut fi dezactivat în Stripe`)
        }
      },
    ],
  },
  fields: [
    { name: 'usage', type: 'ui', admin: { components: { Field: '@/components/admin/CouponUsage#CouponUsage' } } },
    {
      type: 'row',
      fields: [
        {
          name: 'code',
          type: 'text',
          label: 'Codul',
          required: true,
          unique: true,
          index: true,
          ...TERM,
          admin: { width: '60%', description: 'Ce scrie clientul. Litere, cifre, - și _ (se salvează cu majuscule). Ex.: PRIMALUNA, VARA-10.' },
          validate: (value: unknown) =>
            typeof value === 'string' && COUPON_CODE_RE.test(normalizeCouponCode(value)) ? true : 'Între 3 și 40 de caractere: litere, cifre, - și _.',
        },
        {
          name: 'active',
          type: 'checkbox',
          label: 'Activ',
          defaultValue: true,
          admin: { width: '40%', description: 'Debifat: codul nu mai merge pe site (și nici în Stripe).' },
        },
      ],
    },
    {
      name: 'kind',
      type: 'select',
      label: 'Tipul reducerii',
      required: true,
      defaultValue: 'percent',
      ...TERM,
      options: [
        { label: 'Prima lună gratuită (abonament cu plată lunară)', value: 'free-month' },
        { label: 'Procent din preț', value: 'percent' },
        { label: 'Sumă fixă, în lei', value: 'amount' },
      ],
      admin: {
        description:
          'Prima lună gratuită: abonamentul e cel normal, de 12 luni; prima plată e 0 lei pentru plan, iar din luna a doua se plătește automat prețul întreg.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'percentOff',
          type: 'number',
          label: 'Procent (%)',
          min: 1,
          max: 100,
          ...TERM,
          admin: { width: '33%', condition: (data) => data?.kind === 'percent' },
          validate: (value: unknown, { siblingData }: { siblingData: Record<string, unknown> }) =>
            siblingData?.kind !== 'percent' || (typeof value === 'number' && value >= 1 && value <= 100) ? true : 'Un procent între 1 și 100.',
        },
        {
          name: 'amountOff',
          type: 'number',
          label: 'Suma (lei)',
          min: 1,
          ...TERM,
          admin: { width: '33%', condition: (data) => data?.kind === 'amount' },
          validate: (value: unknown, { siblingData }: { siblingData: Record<string, unknown> }) =>
            siblingData?.kind !== 'amount' || (typeof value === 'number' && value >= 1) ? true : 'O sumă de cel puțin 1 leu.',
        },
        {
          name: 'duration',
          type: 'select',
          label: 'La abonamentul lunar',
          defaultValue: 'once',
          ...TERM,
          options: [
            { label: 'Doar la prima plată', value: 'once' },
            { label: 'La fiecare plată (toate cele 12)', value: 'forever' },
          ],
          admin: { width: '34%', condition: (data) => data?.kind !== 'free-month', description: 'La plata unică (un plic, integral) nu contează.' },
        },
      ],
    },
    {
      name: 'includeShipping',
      type: 'checkbox',
      label: 'Se aplică și transportului',
      defaultValue: false,
      ...TERM,
      admin: {
        description:
          'Bifat: reducerea acoperă și transportul (Sameday 20 lei la adresă, 15 lei la easybox; internațional 15 lei); la „Prima lună gratuită” clientul plătește 0 lei în prima lună, oricum alege livrarea. Nebifat: transportul se plătește normal.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'lines',
          type: 'select',
          label: 'Pentru',
          hasMany: true,
          required: true,
          defaultValue: ['posta-lunii', 'posta-secreta'],
          ...TERM,
          options: [
            { label: 'Poșta Lunii', value: 'posta-lunii' },
            { label: 'Poșta Secretă', value: 'posta-secreta' },
          ],
          admin: { width: '50%' },
        },
        {
          name: 'variants',
          type: 'select',
          label: 'Variantele',
          hasMany: true,
          defaultValue: ['lunar', 'anual-recurent', 'anual-integral'],
          ...TERM,
          options: [
            { label: 'Un singur plic', value: 'lunar' },
            { label: 'Abonament, plată lunară', value: 'anual-recurent' },
            { label: 'Abonament, plătit integral', value: 'anual-integral' },
          ],
          admin: { width: '50%', condition: (data) => data?.kind !== 'free-month' },
          validate: (value: unknown, { siblingData }: { siblingData: Record<string, unknown> }) =>
            siblingData?.kind === 'free-month' || (Array.isArray(value) && value.length > 0) ? true : 'Alege cel puțin o variantă.',
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'firstOrderOnly',
          type: 'checkbox',
          label: 'Doar la prima comandă',
          defaultValue: false,
          ...TERM,
          admin: { width: '34%', description: 'Refuzat dacă pe emailul clientului există deja o comandă plătită.' },
        },
        {
          name: 'maxRedemptions',
          type: 'number',
          label: 'De câte ori se poate folosi, în total',
          min: 1,
          ...TERM,
          admin: { width: '33%', description: 'Gol = nelimitat.' },
        },
        {
          name: 'expiresAt',
          type: 'date',
          label: 'Valabil până la (inclusiv)',
          ...TERM,
          admin: { width: '33%', date: { pickerAppearance: 'dayOnly', displayFormat: 'd MMM yyyy' }, description: 'Gol = fără termen.' },
          validate: (value: unknown, { operation }: { operation?: string }) =>
            operation !== 'create' || !value || new Date(value as string).getTime() > Date.now() - 86_400_000 ? true : 'Data trebuie să fie azi sau în viitor.',
        },
      ],
    },
    { name: 'notes', type: 'textarea', label: 'Notă internă', admin: { description: 'Pentru cine e codul, din ce campanie etc. Nu o vede clientul.' } },
    { name: 'stripeCouponId', type: 'text', label: 'Cupon Stripe', admin: { readOnly: true, position: 'sidebar' } },
    { name: 'stripePromotionCodeId', type: 'text', label: 'Cod promoțional Stripe', index: true, admin: { readOnly: true, position: 'sidebar' } },
    { name: 'livemode', type: 'checkbox', label: 'Creat în contul live', admin: { readOnly: true, position: 'sidebar' } },
  ],
}
