/**
 * Datele formularului de comandă (`/comanda`) și validarea lor. Modul pur:
 * aceeași validare rulează în browser (mesaje imediate) și pe server (singura
 * care contează). Mesajele sunt în română, gata de afișat lângă câmp.
 */
import { isProductLine, isVariantKey, type ProductLine, type VariantKey } from './checkout'
import { countryName, HOME_COUNTRY, isCountry } from './countries'
import { isDeliveryMethod, isMethodAllowed, type DeliveryMethod } from './pricing'
import { BUCHAREST_SECTORS, findCounty } from './ro-counties'

export type CheckoutInput = {
  line: ProductLine
  variant: VariantKey
  country: string
  method: DeliveryMethod
  name: string
  email: string
  phone: string
  county: string
  city: string
  street: string
  details: string
  postalCode: string
  lockerId: number | null
  coupon: string
  terms: boolean
  /** „Nu vreau să primesc noutăți pe email” (F6): refuzul de la comandă, cerut de art. 12 alin. (2) din Legea nr. 506/2004. */
  newsletterOptOut: boolean
}

export type CheckoutField = keyof CheckoutInput
export type CheckoutErrors = Partial<Record<CheckoutField, string>>

/** Ordinea câmpurilor pe ecran: primul câmp greșit primește focusul. */
export const FIELD_ORDER: CheckoutField[] = [
  'variant',
  'country',
  'method',
  'lockerId',
  'name',
  'email',
  'phone',
  'county',
  'city',
  'street',
  'details',
  'postalCode',
  'coupon',
  'terms',
]

export { isVariantKey } from './checkout'

export const EMPTY_CHECKOUT: Omit<CheckoutInput, 'line' | 'variant'> = {
  country: HOME_COUNTRY,
  method: 'posta-romana',
  name: '',
  email: '',
  phone: '',
  county: '',
  city: '',
  street: '',
  details: '',
  postalCode: '',
  lockerId: null,
  coupon: '',
  terms: false,
  newsletterOptOut: false,
}

const text = (value: FormDataEntryValue | null | undefined, max = 200) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '')

/** FormData → date curate (serverul nu are încredere în nimic din browser). */
export function parseCheckoutForm(form: FormData): CheckoutInput {
  const line = text(form.get('line'))
  const variant = text(form.get('variant'))
  const method = text(form.get('method'))
  const lockerId = Number(text(form.get('lockerId')))
  return {
    line: isProductLine(line) ? line : 'posta-lunii',
    variant: isVariantKey(variant) ? variant : 'lunar',
    country: text(form.get('country'), 2).toUpperCase(),
    method: isDeliveryMethod(method) ? method : 'posta-romana',
    name: text(form.get('name'), 120),
    email: text(form.get('email'), 200).toLowerCase(),
    phone: text(form.get('phone'), 30),
    county: text(form.get('county'), 60),
    city: text(form.get('city'), 80),
    street: text(form.get('street'), 200),
    details: text(form.get('details'), 200),
    postalCode: text(form.get('postalCode'), 12),
    lockerId: Number.isInteger(lockerId) && lockerId > 0 ? lockerId : null,
    coupon: text(form.get('coupon'), 40).toUpperCase(),
    terms: form.get('terms') === 'on' || form.get('terms') === 'true',
    newsletterOptOut: form.get('newsletterOptOut') === 'on' || form.get('newsletterOptOut') === 'true',
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/**
 * Telefon românesc (07…, 02…, 03…, sau cu +40 / 0040) ori internațional (cu
 * prefixul țării: +… sau 00…, 7–15 cifre). Regula românească se aplică doar
 * numerelor românești, nu oricărui număr care începe cu „40” (ex. +1 408…).
 */
export function phoneProblem(phone: string, country: string): string | null {
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (!digits) return 'Scrie un număr de telefon — curierul sau poștașul te sună dacă e nevoie.'
  const withPrefix = trimmed.startsWith('+') || digits.startsWith('00')
  const international = digits.replace(/^00/, '')
  const romanian = withPrefix ? international.startsWith('40') : country === HOME_COUNTRY
  if (romanian) {
    const local = withPrefix ? `0${international.slice(2)}` : digits
    return /^0[237]\d{8}$/.test(local) ? null : 'Numărul de telefon pare incomplet (ex. 0722 123 456).'
  }
  if (!withPrefix) return 'Scrie numărul cu prefixul țării (ex. +44 20 7946 0958).'
  return international.length >= 7 && international.length <= 15 ? null : 'Numărul de telefon pare incomplet: verifică prefixul și cifrele.'
}

/** Țările în care adresa poștală cere statul / provincia. */
export const REGION_COUNTRIES = new Set(['US', 'CA'])

/** Câmpurile livrării: destinatarul și adresa sau easybox-ul (comanda nouă și schimbarea din cont). */
export type DeliveryInput = Pick<CheckoutInput, 'country' | 'method' | 'name' | 'phone' | 'county' | 'city' | 'street' | 'details' | 'postalCode' | 'lockerId'>

export function validateCheckout(input: CheckoutInput): CheckoutErrors {
  const errors = validateDelivery(input)
  if (!EMAIL_RE.test(input.email)) errors.email = 'Adresa de email pare greșită — pe ea primești confirmarea.'
  if (input.coupon && !/^[A-Z0-9_-]{2,40}$/.test(input.coupon)) errors.coupon = 'Codul conține caractere nepermise.'
  if (!input.terms) errors.terms = 'Bifează acordul cu Termenii și condițiile ca să poți merge la plată.'
  return errors
}

/** Destinatarul și adresa (sau easybox-ul), pentru metoda și țara alese. */
export function validateDelivery(input: DeliveryInput): CheckoutErrors {
  const errors: CheckoutErrors = {}
  const ro = input.country === HOME_COUNTRY

  if (!isCountry(input.country)) errors.country = 'Nu livrăm încă în această țară.'
  else if (!isMethodAllowed(input.method, input.country)) errors.method = 'Alege una dintre metodele de livrare de mai sus.'

  if (input.name.length < 3) errors.name = 'Scrie numele complet (prenume și nume).'
  const phone = phoneProblem(input.phone, input.country)
  if (phone) errors.phone = phone

  if (input.method === 'sameday-easybox') {
    if (!input.lockerId) errors.lockerId = 'Alege easybox-ul din care vrei să ridici plicul.'
  } else {
    if (ro) {
      const county = findCounty(input.county)
      if (!county) errors.county = 'Alege județul.'
      else if (county.code === 'B' && !BUCHAREST_SECTORS.includes(input.city as (typeof BUCHAREST_SECTORS)[number])) {
        errors.city = 'Alege sectorul.'
      }
    }
    if (REGION_COUNTRIES.has(input.country) && input.county.length < 2) errors.county = input.country === 'US' ? 'Scrie statul (ex. NY).' : 'Scrie provincia (ex. ON).'
    if (!errors.city && input.city.length < 2) errors.city = ro ? 'Scrie localitatea.' : 'Scrie orașul.'
    if (input.street.length < 4) errors.street = 'Scrie strada și numărul.'
    if (ro) {
      if (!/^\d{6}$/.test(input.postalCode)) errors.postalCode = 'Codul poștal are 6 cifre (îl găsești pe posta-romana.ro).'
    } else if (!/^[A-Za-z0-9][A-Za-z0-9 -]{1,10}$/.test(input.postalCode)) {
      errors.postalCode = 'Scrie codul poștal.'
    }
  }
  return errors
}

/** Adresa ca text (afișare, email, eticheta Poștei Române), din câmpuri sau din easybox. */
export function deliveryText(input: DeliveryInput, locker: { name: string; address: string; postalCode: string | null; city: string | null; county: string | null } | null) {
  if (locker) return [input.name, locker.name, locker.address, [locker.postalCode, locker.city].filter(Boolean).join(' '), locker.county].filter(Boolean).join('\n')
  const county = input.country === HOME_COUNTRY ? findCounty(input.county)?.name : REGION_COUNTRIES.has(input.country) ? input.county : null
  return [input.name, input.street, input.details, [input.postalCode, input.city].filter(Boolean).join(' '), county, countryName(input.country)].filter(Boolean).join('\n')
}

export const firstError = (errors: CheckoutErrors) => FIELD_ORDER.find((field) => errors[field])
