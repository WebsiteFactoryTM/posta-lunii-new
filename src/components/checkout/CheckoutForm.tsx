'use client'

import Link from 'next/link'
import { startTransition, useActionState, useCallback, useEffect, useId, useRef, useState, useTransition } from 'react'

import { checkCoupon, startCheckout, type CheckoutState, type CouponState } from '@/app/(frontend)/comanda/actions'
import type { ProductLine, VariantKey } from '@/lib/checkout'
import { EMPTY_CHECKOUT, firstError, REGION_COUNTRIES, validateCheckout, type CheckoutErrors, type CheckoutField, type CheckoutInput } from '@/lib/checkout-form'
import { COUNTRY_OPTIONS, HOME_COUNTRY } from '@/lib/countries'
import { readMetaIds } from '@/lib/meta-pixel'
import { deliveryMethodsFor, priceOrder, shippingLabel, type DeliveryMethod, type Discount } from '@/lib/pricing'
import { BUCHAREST_SECTORS, RO_COUNTIES } from '@/lib/ro-counties'
import { hasMarketingConsent } from '../CookieConsent'
import { EasyboxPicker, type Easybox } from './EasyboxPicker'

/**
 * Pagina de comandă (§4.3): ce comanzi → livrare → date → cod → acorduri →
 * sumar. Totalul se calculează cu `priceOrder`, aceeași funcție pe care o
 * folosește serverul pentru sesiunea Stripe. Datele rămân în tab
 * (sessionStorage), ca la întoarcerea de pe pagina de plată să nu fie scrise din
 * nou; nu rămân în browser după închiderea lui (un calculator folosit de mai mulți).
 */

type Props = {
  initialLine: ProductLine
  initialVariant: VariantKey
  firstEditionLabel: string
  canceled: boolean
}

type Values = Omit<CheckoutInput, 'lockerId'> & { locker: Easybox | null }

const STORAGE_KEY = 'pl-comanda-v1'

/** Câmpurile care depind de țară și de metoda de livrare: erorile lor nu mai contează după o schimbare. */
const DELIVERY_FIELDS: CheckoutField[] = ['method', 'lockerId', 'county', 'city', 'street', 'details', 'postalCode']

const COUPON_UNAVAILABLE: CouponState = { status: 'error', message: 'Nu am putut verifica acum codul. Încearcă din nou peste un minut.' }

/** Verificarea codului, fără excepții: o conexiune căzută devine un mesaj, nu o eroare neprinsă. */
const safeCheckCoupon = (code: string, line: string, variant: string) => checkCoupon(code, line, variant).catch((): CouponState => COUPON_UNAVAILABLE)

const LINES: Record<ProductLine, { name: string; audience: string }> = {
  'posta-lunii': { name: 'Poșta Lunii', audience: 'pentru adulți' },
  'posta-secreta': { name: 'Poșta Secretă', audience: 'pentru copii' },
}

const VARIANT_OPTIONS: Array<{ key: VariantKey; title: string; detail: string }> = [
  { key: 'anual-recurent', title: 'Abonament 12 luni', detail: '55 lei / lună, plătit lunar' },
  { key: 'anual-integral', title: 'Abonament 12 luni, plătit integral', detail: '660 lei o singură dată' },
  { key: 'lunar', title: 'Un singur plic', detail: '60 lei, o dată' },
]

const METHOD_TEXT: Record<DeliveryMethod, { title: string; text: string }> = {
  'posta-romana': {
    title: 'Poșta Română',
    text: 'Plicul vine de obicei în cutia poștală. Dacă nu poate fi lăsat acolo, îl ridici de la oficiul poștal de care aparții.',
  },
  'sameday-home': { title: 'Sameday, la adresă', text: 'Curierul Sameday îți aduce plicul la adresa ta.' },
  'sameday-easybox': { title: 'Sameday, la easybox', text: 'Ridici plicul din easybox-ul ales, oricând îți convine.' },
  'posta-international': {
    title: 'Poșta Română, internațional',
    text: 'Plicul pleacă prin Poșta Română la adresa ta din străinătate.',
  },
}

const lei = (value: number) => `${value.toLocaleString('ro-RO', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })} lei`

export function CheckoutForm({ initialLine, initialVariant, firstEditionLabel, canceled }: Props) {
  const id = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const [state, formAction, pending] = useActionState<CheckoutState, FormData>(startCheckout, { status: 'idle' })
  const [values, setValues] = useState<Values>({ ...EMPTY_CHECKOUT, line: initialLine, variant: initialVariant, locker: null })
  const [errors, setErrors] = useState<CheckoutErrors>({})
  const [restored, setRestored] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [meta, setMeta] = useState<{ marketing: boolean; fbp?: string; fbc?: string }>({ marketing: false })

  const [coupon, setCoupon] = useState<{ discount: Discount | null; state: CouponState }>({ discount: null, state: { status: 'idle' } })
  const [couponOpen, setCouponOpen] = useState(false)
  const [checking, startChecking] = useTransition()

  // Datele salvate (întoarcerea de pe Stripe) se citesc după hidratare, ca
  // serverul și browserul să randeze la fel prima dată.
  useEffect(() => {
    try {
      // Versiunile vechi țineau datele în localStorage (pe termen nelimitat): le ștergem.
      localStorage.removeItem(STORAGE_KEY)
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Values> | null
      if (saved && typeof saved === 'object') {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- citire unică din sessionStorage după hidratare
        setValues((current) => ({ ...current, ...saved, line: initialLine, variant: initialVariant, terms: false }))
        if (saved.coupon) {
          setCouponOpen(true)
          // Codul folosit înainte de plata anulată se aplică din nou, ca sumarul să-l arate.
          const code = String(saved.coupon).trim()
          void safeCheckCoupon(code, initialLine, initialVariant).then((result) =>
            setCoupon(result.status === 'ok' ? { discount: result.discount, state: result } : { discount: null, state: result }),
          )
        }
      }
    } catch {
      // date corupte: pornim de la zero
    }
    setRestored(true)
    const marketing = hasMarketingConsent()
    setMeta({ marketing, ...(marketing ? readMetaIds() : {}) })
  }, [initialLine, initialVariant])

  useEffect(() => {
    if (!restored) return
    try {
      // Bifa de Termeni nu se păstrează: se dă din nou la fiecare comandă.
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...values, terms: false }))
    } catch {
      // spațiu plin sau mod privat: nu e grav
    }
  }, [values, restored])

  const methods = deliveryMethodsFor(values.country)
  const method: DeliveryMethod = methods.includes(values.method) ? values.method : methods[0]
  const price = priceOrder({ line: values.line, variant: values.variant, method, discount: coupon.discount })
  const ro = values.country === HOME_COUNTRY
  const easybox = method === 'sameday-easybox'
  const bucharest = ro && values.county === 'B'

  const input = (): CheckoutInput => ({ ...values, method, lockerId: values.locker?.lockerId ?? null })

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((current) => ({ ...current, [key]: value }))
    if (key === 'method') clearErrors(DELIVERY_FIELDS)
    else if (errors[key as CheckoutField]) setErrors((current) => ({ ...current, [key]: undefined }))
  }

  /** Erorile câmpurilor ascunse acum (altă livrare, altă țară) nu mai blochează și nu se mai numără. */
  const clearErrors = (fields: CheckoutField[]) =>
    setErrors((current) => (fields.some((field) => current[field]) ? Object.fromEntries(Object.entries(current).filter(([field]) => !fields.includes(field as CheckoutField))) : current))

  const focusField = useCallback(
    (field: CheckoutField | undefined) => {
      if (!field) return
      const element = formRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`)
      element?.focus({ preventScroll: true })
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    },
    [formRef],
  )

  // Erorile venite de la server (aceleași reguli, plus easybox / cod verificate acolo).
  useEffect(() => {
    if (state.status === 'invalid') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sincronizare cu răspunsul acțiunii
      setErrors(state.errors)
      if (state.errors.coupon) setCouponOpen(true)
      focusField(firstError(state.errors))
    }
  }, [state, focusField])

  // O altă variantă sau linie poate schimba regulile codului: se verifică din nou.
  const appliedCode = coupon.discount?.code
  useEffect(() => {
    if (!appliedCode) return
    let active = true
    void safeCheckCoupon(appliedCode, values.line, values.variant).then((result) => {
      if (!active) return
      setCoupon(result.status === 'ok' ? { discount: result.discount, state: result } : { discount: null, state: result })
    })
    return () => {
      active = false
    }
  }, [values.line, values.variant, appliedCode])

  const applyCoupon = () => {
    const code = values.coupon.trim()
    if (!code) {
      setCoupon({ discount: null, state: { status: 'error', message: 'Scrie codul de reducere.' } })
      return
    }
    startChecking(async () => {
      const result = await safeCheckCoupon(code, values.line, values.variant)
      setCoupon(result.status === 'ok' ? { discount: result.discount, state: result } : { discount: null, state: result })
      if (result.status === 'ok') setErrors((current) => ({ ...current, coupon: undefined }))
    })
  }

  const removeCoupon = () => {
    set('coupon', '')
    setCoupon({ discount: null, state: { status: 'idle' } })
  }

  // Acțiunea se pornește de aici, nu prin `action={…}` pe formular: React 19
  // resetează formularul după o acțiune trimisă așa, iar câmpurile controlate
  // (bifa de Termeni, radio-urile) ar rămâne desincronizate de stare.
  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return
    // Un cod scris dar neaplicat nu pleacă la plată pe tăcute: se verifică întâi.
    const typedCoupon = values.coupon.trim().toUpperCase()
    const found = validateCheckout(input())
    if (typedCoupon && coupon.discount?.code !== typedCoupon && !found.coupon) {
      found.coupon = 'Apasă „Aplică” ca să vezi reducerea, sau șterge codul.'
    }
    if (Object.keys(found).length) {
      setErrors(found)
      if (found.coupon) setCouponOpen(true)
      focusField(firstError(found))
      return
    }
    const data = new FormData(event.currentTarget)
    startTransition(() => formAction(data))
  }

  const fieldProps = (field: CheckoutField) => ({
    id: `${id}-${field}`,
    'data-field': field,
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${id}-${field}-error` : undefined,
  })

  const errorText = (field: CheckoutField) =>
    errors[field] ? (
      <span className="pl-field__error" id={`${id}-${field}-error`}>
        {errors[field]}
      </span>
    ) : null

  const shippingLine = price.lines.find((l) => l.kind === 'shipping')
  const discountLine = price.lines.find((l) => l.kind === 'discount')
  const errorCount = Object.values(errors).filter(Boolean).length

  return (
    <form ref={formRef} className="pl-co" onSubmit={onSubmit} noValidate>
      <input type="hidden" name="line" value={values.line} />
      <input type="hidden" name="lockerId" value={easybox ? (values.locker?.lockerId ?? '') : ''} />
      <input type="hidden" name="marketing" value={meta.marketing ? '1' : '0'} />
      <input type="hidden" name="fbp" value={meta.fbp ?? ''} />
      <input type="hidden" name="fbc" value={meta.fbc ?? ''} />

      <div className="pl-co__main">
        {canceled ? (
          <p className="pl-co__notice" role="status">
            Plata nu a fost finalizată și nu ți-am luat niciun ban. Datele tale sunt încă aici — verifică-le și încearcă din nou.
          </p>
        ) : null}

        {/* 1. Ce comanzi */}
        <section className="pl-co__card" aria-labelledby={`${id}-s1`}>
          <h2 className="pl-co__h" id={`${id}-s1`}>
            <span className="pl-co__step" aria-hidden="true">1</span> Ce comanzi
          </h2>
          <div className="pl-co__lines" role="radiogroup" aria-label="Produsul">
            {(Object.keys(LINES) as ProductLine[]).map((line) => (
              <label key={line} className="pl-co__line">
                <input type="radio" name="lineChoice" value={line} checked={values.line === line} onChange={() => set('line', line)} />
                <span>
                  <b>{LINES[line].name}</b> {LINES[line].audience}
                </span>
              </label>
            ))}
          </div>
          <fieldset className="pl-co__options">
            <legend className="pl-sr">Varianta</legend>
            {VARIANT_OPTIONS.map((option) => (
              <label key={option.key} className="pl-co__option">
                <input
                  type="radio"
                  name="variant"
                  value={option.key}
                  checked={values.variant === option.key}
                  onChange={() => set('variant', option.key)}
                  {...(option.key === values.variant ? { 'data-field': 'variant' } : {})}
                />
                <span className="pl-co__option-text">
                  <b>{option.title}</b>
                  <span>{option.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="pl-co__hint">Primul plic: ediția {firstEditionLabel}.</p>
        </section>

        {/* 2. Livrare */}
        <section className="pl-co__card" aria-labelledby={`${id}-s2`}>
          <h2 className="pl-co__h" id={`${id}-s2`}>
            <span className="pl-co__step" aria-hidden="true">2</span> Livrare
          </h2>
          <label className="pl-field">
            Țara
            <select
              {...fieldProps('country')}
              name="country"
              autoComplete="country"
              value={values.country}
              onChange={(event) => {
                const country = event.target.value
                setValues((current) => ({ ...current, country, method: deliveryMethodsFor(country)[0], county: '', city: country === current.country ? current.city : '' }))
                clearErrors([...DELIVERY_FIELDS, 'country', 'phone'])
              }}
            >
              {COUNTRY_OPTIONS.map((country) => (
                <option key={country.code} value={country.code}>
                  {country.name}
                </option>
              ))}
            </select>
            {errorText('country')}
          </label>

          <fieldset className="pl-co__methods">
            <legend className="pl-co__legend">Cum vrei să primești plicul?</legend>
            {methods.map((option) => (
              <label key={option} className="pl-co__method">
                <input
                  type="radio"
                  name="method"
                  value={option}
                  checked={method === option}
                  onChange={() => set('method', option)}
                  {...(option === method ? fieldProps('method') : {})}
                />
                <span className="pl-co__method-text">
                  <span className="pl-co__method-head">
                    <b>{METHOD_TEXT[option].title}</b>
                    <span className={`pl-co__price${shippingLabel(values.variant, option) === 'Gratuit' ? ' is-free' : ''}`}>
                      {shippingLabel(values.variant, option)}
                    </span>
                  </span>
                  <span>{METHOD_TEXT[option].text}</span>
                </span>
              </label>
            ))}
            {errorText('method')}
          </fieldset>
          {ro && values.variant === 'anual-integral' && method !== 'posta-romana' ? (
            <p className="pl-co__hint">Transportul celor 12 plicuri se plătește acum, odată cu abonamentul: 20 lei pentru fiecare lună. Cu Poșta Română, livrarea e gratuită.</p>
          ) : null}
          {!ro ? <p className="pl-co__hint">În afara României livrăm doar prin Poșta Română.</p> : null}

          {easybox ? (
            <div className="pl-co__easybox">
              {values.locker ? (
                <div className="pl-co__locker" aria-live="polite">
                  <span className="pl-co__locker-name">{values.locker.name}</span>
                  <span>
                    {values.locker.address}, {values.locker.city}
                  </span>
                </div>
              ) : null}
              <button
                type="button"
                className={`pl-btn ${values.locker ? 'pl-btn--ghost' : 'pl-btn--gold'} pl-btn--sm`}
                onClick={() => setPickerOpen(true)}
                {...fieldProps('lockerId')}
              >
                {values.locker ? 'Schimbă easybox-ul' : 'Alege easybox-ul'}
              </button>
              {errorText('lockerId')}
              <EasyboxPicker
                open={pickerOpen}
                selected={values.locker}
                onClose={() => setPickerOpen(false)}
                onSelect={(locker) => {
                  set('locker', locker)
                  setErrors((current) => ({ ...current, lockerId: undefined }))
                  setPickerOpen(false)
                }}
              />
            </div>
          ) : null}
        </section>

        {/* 3. Date */}
        <section className="pl-co__card" aria-labelledby={`${id}-s3`}>
          <h2 className="pl-co__h" id={`${id}-s3`}>
            <span className="pl-co__step" aria-hidden="true">3</span> {easybox ? 'Datele tale' : 'Datele tale și adresa'}
          </h2>
          <div className="pl-co__grid">
            <label className="pl-field pl-co__full">
              Nume și prenume
              <input {...fieldProps('name')} name="name" autoComplete="name" value={values.name} onChange={(e) => set('name', e.target.value)} />
              {errorText('name')}
            </label>
            <label className="pl-field">
              Email
              <input
                {...fieldProps('email')}
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                value={values.email}
                onChange={(e) => set('email', e.target.value)}
              />
              {errorText('email')}
            </label>
            <label className="pl-field">
              Telefon
              <input
                {...fieldProps('phone')}
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder={ro ? '07xx xxx xxx' : '+…'}
                value={values.phone}
                onChange={(e) => set('phone', e.target.value)}
              />
              {errorText('phone')}
            </label>

            {easybox ? null : (
              <>
                {ro ? (
                  <label className="pl-field">
                    Județ
                    <select
                      {...fieldProps('county')}
                      name="county"
                      autoComplete="address-level1"
                      value={values.county}
                      onChange={(e) => {
                        const county = e.target.value
                        setValues((current) => ({ ...current, county, city: county === 'B' || current.county === 'B' ? '' : current.city }))
                        if (errors.county) setErrors((current) => ({ ...current, county: undefined }))
                      }}
                    >
                      <option value="">Alege județul</option>
                      {RO_COUNTIES.map((county) => (
                        <option key={county.code} value={county.code}>
                          {county.name}
                        </option>
                      ))}
                    </select>
                    {errorText('county')}
                  </label>
                ) : REGION_COUNTRIES.has(values.country) ? (
                  <label className="pl-field">
                    {values.country === 'US' ? 'Stat' : 'Provincie'}
                    <input
                      {...fieldProps('county')}
                      name="county"
                      autoComplete="address-level1"
                      placeholder={values.country === 'US' ? 'ex. NY' : 'ex. ON'}
                      value={values.county}
                      onChange={(e) => set('county', e.target.value)}
                    />
                    {errorText('county')}
                  </label>
                ) : null}
                <label className="pl-field">
                  {bucharest ? 'Sector' : ro ? 'Localitate' : 'Oraș'}
                  {bucharest ? (
                    <select {...fieldProps('city')} name="city" value={values.city} onChange={(e) => set('city', e.target.value)}>
                      <option value="">Alege sectorul</option>
                      {BUCHAREST_SECTORS.map((sector) => (
                        <option key={sector} value={sector}>
                          {sector}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input {...fieldProps('city')} name="city" autoComplete="address-level2" value={values.city} onChange={(e) => set('city', e.target.value)} />
                  )}
                  {errorText('city')}
                </label>
                <label className="pl-field pl-co__full">
                  Strada și numărul
                  <input {...fieldProps('street')} name="street" autoComplete="address-line1" value={values.street} onChange={(e) => set('street', e.target.value)} />
                  {errorText('street')}
                </label>
                <label className="pl-field">
                  <span>
                    Bloc, scară, etaj, apartament <span className="pl-co__optional">(dacă e cazul)</span>
                  </span>
                  <input {...fieldProps('details')} name="details" autoComplete="address-line2" value={values.details} onChange={(e) => set('details', e.target.value)} />
                  {errorText('details')}
                </label>
                <label className="pl-field">
                  Cod poștal
                  <input
                    {...fieldProps('postalCode')}
                    name="postalCode"
                    autoComplete="postal-code"
                    inputMode={ro ? 'numeric' : 'text'}
                    maxLength={ro ? 6 : 10}
                    value={values.postalCode}
                    onChange={(e) => set('postalCode', ro ? e.target.value.replace(/\D/g, '') : e.target.value)}
                  />
                  {errorText('postalCode')}
                </label>
              </>
            )}
          </div>
        </section>

        {/* 4. Cod de reducere */}
        <section className="pl-co__card pl-co__card--slim" aria-label="Cod de reducere">
          {couponOpen ? (
            <div className="pl-co__coupon">
              <label className="pl-field">
                Cod de reducere
                <span className="pl-co__coupon-row">
                  <input
                    {...fieldProps('coupon')}
                    name="coupon"
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    value={values.coupon}
                    readOnly={Boolean(coupon.discount)}
                    onChange={(e) => {
                      // Codurile nu au spații: un spațiu copiat din email nu strică potrivirea.
                      set('coupon', e.target.value.toUpperCase().replace(/\s+/g, ''))
                      if (coupon.state.status === 'error') setCoupon({ discount: null, state: { status: 'idle' } })
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        if (!coupon.discount) applyCoupon()
                      }
                    }}
                  />
                  {coupon.discount ? (
                    <button type="button" className="pl-btn pl-btn--ghost pl-btn--sm" onClick={removeCoupon}>
                      Șterge
                    </button>
                  ) : (
                    <button type="button" className="pl-btn pl-btn--ghost pl-btn--sm" onClick={applyCoupon} disabled={checking} aria-busy={checking}>
                      {checking ? 'Verific…' : 'Aplică'}
                    </button>
                  )}
                </span>
                <span aria-live="polite">
                  {coupon.state.status === 'ok' ? <span className="pl-co__ok">{coupon.state.message}</span> : null}
                  {coupon.state.status === 'error' ? <span className="pl-field__error">{coupon.state.message}</span> : null}
                </span>
                {coupon.state.status !== 'error' ? errorText('coupon') : null}
              </label>
            </div>
          ) : (
            <button type="button" className="pl-co__link" onClick={() => setCouponOpen(true)} aria-expanded={false}>
              Ai un cod de reducere?
            </button>
          )}
        </section>
      </div>

      {/* Sumar */}
      <aside className="pl-co__side" aria-labelledby={`${id}-sum`}>
        <div className="pl-co__summary">
          <h2 className="pl-co__h" id={`${id}-sum`}>
            Sumar
          </h2>
          <dl className="pl-co__lines-sum">
            <div>
              <dt>
                {LINES[values.line].name} — {VARIANT_OPTIONS.find((o) => o.key === values.variant)?.title.toLowerCase()}
              </dt>
              <dd>{lei(price.planAmount)}</dd>
            </div>
            <div>
              <dt>
                Transport — {METHOD_TEXT[method].title}
                {shippingLine && shippingLine.quantity > 1 ? ` (${lei(shippingLine.unitAmount)} × ${shippingLine.quantity})` : ''}
              </dt>
              <dd>{shippingLine ? lei(shippingLine.total) : 'Gratuit'}</dd>
            </div>
            {discountLine ? (
              <div className="pl-co__discount">
                <dt>Reducere {coupon.discount?.code}</dt>
                <dd>−{lei(price.discountAmount)}</dd>
              </div>
            ) : null}
            <div className="pl-co__total">
              <dt>{price.recurring ? 'De plată acum' : 'Total'}</dt>
              <dd>{lei(price.dueNow)}</dd>
            </div>
          </dl>
          {price.recurring ? (
            <p className="pl-co__recurring">
              Apoi {lei(price.monthlyAfter ?? 0)} pe lună, încă 11 luni (12 plicuri în total).
              {price.discountedPayments > 1 && price.discountedPayments < 12
                ? ` Reducerea se aplică primelor ${price.discountedPayments} plăți; după aceea, ${lei(price.planAmount + (shippingLine?.unitAmount ?? 0))} pe lună.`
                : ''}{' '}
              Poți opri abonamentul oricând din contul tău.
            </p>
          ) : null}

          <div className={`pl-terms${errors.terms ? ' is-error' : ''}`}>
            <label className="pl-terms__label" htmlFor={`${id}-terms`}>
              <input
                id={`${id}-terms`}
                data-field="terms"
                type="checkbox"
                name="terms"
                checked={values.terms}
                aria-invalid={errors.terms ? true : undefined}
                aria-describedby={errors.terms ? `${id}-terms-error` : undefined}
                onChange={(e) => set('terms', e.target.checked)}
              />
              <span>
                Am citit și accept <Link href="/termeni-si-conditii">Termenii și condițiile</Link>, inclusiv condițiile abonamentului și ale dreptului de
                retragere, și am luat la cunoștință <Link href="/politica-de-confidentialitate">Politica de confidențialitate</Link>.
              </span>
            </label>
            {errors.terms ? (
              <p id={`${id}-terms-error`} className="pl-terms__error">
                {errors.terms}
              </p>
            ) : null}
          </div>
          <p className="pl-co__fine">Îți vom trimite pe email noutăți despre ediții și oferte; te poți dezabona oricând, din orice email.</p>

          {state.status === 'error' ? (
            <p className="pl-co__alert" role="alert">
              {state.message}
            </p>
          ) : null}
          {errorCount > 0 ? (
            <p className="pl-co__alert" role="alert">
              {errorCount === 1 ? 'Un câmp are nevoie de atenție.' : `${errorCount} câmpuri au nevoie de atenție.`}
            </p>
          ) : null}

          <button type="submit" className="pl-btn pl-btn--gold pl-btn--block pl-co__pay" disabled={pending} aria-busy={pending}>
            {pending ? 'Se deschide plata…' : `Continuă către plată · ${lei(price.dueNow)}`}
          </button>
          <p className="pl-co__secure">Plata se face securizat prin Stripe. Factura o primești pe email.</p>
        </div>
      </aside>

      {/* Bara fixă de pe telefon */}
      <div className="pl-co__bar">
        <span className="pl-co__bar-total">
          <span>{price.recurring ? 'Acum' : 'Total'}</span>
          <b>{lei(price.dueNow)}</b>
        </span>
        <button type="submit" className="pl-btn pl-btn--gold pl-btn--sm" disabled={pending}>
          {pending ? 'Se deschide…' : 'Continuă către plată'}
        </button>
      </div>
    </form>
  )
}

