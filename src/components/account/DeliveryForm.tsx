'use client'

import Link from 'next/link'
import { startTransition, useActionState, useCallback, useEffect, useId, useRef, useState } from 'react'

import type { DeliveryState } from '@/app/(frontend)/cont/actions'
import { AddressFields, type AddressValues } from '@/components/checkout/AddressFields'
import { EasyboxPicker, type Easybox } from '@/components/checkout/EasyboxPicker'
import { firstError, validateDelivery, type CheckoutErrors, type CheckoutField, type DeliveryInput } from '@/lib/checkout-form'
import { COUNTRY_OPTIONS, HOME_COUNTRY } from '@/lib/countries'
import type { DeliveryMethod } from '@/lib/pricing'

export type DeliveryValues = AddressValues & { method: DeliveryMethod; name: string; phone: string; locker: Easybox | null }

type Props = {
  action: (state: DeliveryState, form: FormData) => Promise<DeliveryState>
  /** Metodele între care poate alege clientul (azi una singură: cea a comenzii, vezi `allowedMethods`). */
  methods: DeliveryMethod[]
  initial: DeliveryValues
}

const METHOD_TEXT: Partial<Record<DeliveryMethod, { title: string; text: string }>> = {
  'sameday-home': { title: 'La adresă', text: 'Curierul Sameday îți aduce plicul acasă sau la birou.' },
  'sameday-easybox': { title: 'La easybox', text: 'Ridici plicul din easybox-ul ales, oricând îți convine.' },
}

/**
 * Schimbarea livrării din cont (F4-3): destinatarul, adresa sau easybox-ul.
 * Aceleași câmpuri și aceeași validare ca pe pagina de comandă; serverul
 * verifică din nou și salvează pe comandă și pe plicurile încă neexpediate.
 */
export function DeliveryForm({ action, methods, initial }: Props) {
  const id = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const [state, formAction, pending] = useActionState(action, { status: 'idle' })
  const [values, setValues] = useState<DeliveryValues>(initial)
  const [errors, setErrors] = useState<CheckoutErrors>({})
  const [pickerOpen, setPickerOpen] = useState(false)

  const international = values.method === 'posta-international'
  const easybox = values.method === 'sameday-easybox'
  const ro = values.country === HOME_COUNTRY

  const input = (): DeliveryInput => ({ ...values, lockerId: values.locker?.lockerId ?? null })

  const clear = (fields: CheckoutField[]) =>
    setErrors((current) => (fields.some((field) => current[field]) ? Object.fromEntries(Object.entries(current).filter(([field]) => !fields.includes(field as CheckoutField))) : current))

  const patch = (next: Partial<DeliveryValues>) => {
    setValues((current) => ({ ...current, ...next }))
    clear(Object.keys(next) as CheckoutField[])
  }

  const focusField = useCallback((field: CheckoutField | undefined) => {
    if (!field) return
    const element = formRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [])

  useEffect(() => {
    if (state.status === 'invalid') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sincronizare cu răspunsul acțiunii
      setErrors(state.errors)
      focusField(firstError(state.errors))
    }
  }, [state, focusField])

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return
    const found = validateDelivery(input())
    if (Object.keys(found).length) {
      setErrors(found)
      focusField(firstError(found))
      return
    }
    const data = new FormData(event.currentTarget)
    startTransition(() => formAction(data))
  }

  const generalError = state.status === 'error' || state.status === 'invalid' ? state.message : undefined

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

  return (
    <form ref={formRef} className="pl-co pl-acc-form" onSubmit={onSubmit} noValidate>
      <input type="hidden" name="lockerId" value={easybox ? (values.locker?.lockerId ?? '') : ''} />
      {methods.length === 1 ? <input type="hidden" name="method" value={values.method} /> : null}
      {international ? null : <input type="hidden" name="country" value={HOME_COUNTRY} />}

      {methods.length > 1 ? (
        <fieldset className="pl-co__methods" style={{ marginTop: 0 }}>
          <legend className="pl-co__legend">Cum vrei să primești plicul?</legend>
          {methods.map((method) => (
            <label key={method} className="pl-co__method">
              <input type="radio" name="method" value={method} checked={values.method === method} onChange={() => patch({ method })} {...(method === values.method ? fieldProps('method') : {})} />
              <span className="pl-co__method-text">
                <b>{METHOD_TEXT[method]?.title ?? method}</b>
                <span>{METHOD_TEXT[method]?.text}</span>
              </span>
            </label>
          ))}
          {errorText('method')}
        </fieldset>
      ) : null}

      {easybox ? (
        <div className="pl-co__easybox" style={{ marginTop: 0 }}>
          {values.locker ? (
            <div className="pl-co__locker" aria-live="polite">
              <span className="pl-co__locker-name">{values.locker.name}</span>
              <span>{[values.locker.address, values.locker.city].filter(Boolean).join(', ')}</span>
            </div>
          ) : null}
          <button type="button" className={`pl-btn ${values.locker ? 'pl-btn--ghost' : 'pl-btn--gold'} pl-btn--sm`} onClick={() => setPickerOpen(true)} {...fieldProps('lockerId')}>
            {values.locker ? 'Alege alt easybox' : 'Alege easybox-ul'}
          </button>
          {errorText('lockerId')}
          <EasyboxPicker
            open={pickerOpen}
            selected={values.locker}
            onClose={() => setPickerOpen(false)}
            onSelect={(locker) => {
              patch({ locker })
              clear(['lockerId'])
              setPickerOpen(false)
            }}
          />
        </div>
      ) : null}

      <div className="pl-co__grid">
        <label className="pl-field pl-co__full">
          Numele destinatarului
          <input {...fieldProps('name')} name="name" autoComplete="name" value={values.name} onChange={(e) => patch({ name: e.target.value })} />
          {errorText('name')}
        </label>
        <label className="pl-field pl-co__full">
          Telefon
          <input
            {...fieldProps('phone')}
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={ro ? '07xx xxx xxx' : '+…'}
            value={values.phone}
            onChange={(e) => patch({ phone: e.target.value })}
          />
          {errorText('phone')}
        </label>

        {international ? (
          <label className="pl-field pl-co__full">
            Țara
            <select
              {...fieldProps('country')}
              name="country"
              autoComplete="country"
              value={values.country}
              onChange={(e) => patch({ country: e.target.value, county: '' })}
            >
              {COUNTRY_OPTIONS.filter((country) => country.code !== HOME_COUNTRY).map((country) => (
                <option key={country.code} value={country.code}>
                  {country.name}
                </option>
              ))}
            </select>
            {errorText('country')}
          </label>
        ) : null}

        {easybox ? null : <AddressFields values={values} onChange={patch} fieldProps={fieldProps} errorText={errorText} />}
      </div>

      {generalError ? (
        <p className="pl-acc-error" role="alert">
          {generalError}
        </p>
      ) : null}
      {Object.values(errors).some(Boolean) ? (
        <p className="pl-acc-error" role="alert">
          Verifică {Object.values(errors).filter(Boolean).length === 1 ? 'câmpul marcat' : 'câmpurile marcate'} mai sus.
        </p>
      ) : null}

      <div className="pl-acc-buttons">
        <button type="submit" className="pl-btn pl-btn--gold" disabled={pending} aria-busy={pending || undefined}>
          {pending ? 'Se salvează…' : 'Salvează livrarea'}
        </button>
        <Link className="pl-acc-link pl-acc-link--muted" href="/cont">
          Renunță
        </Link>
      </div>
    </form>
  )
}
