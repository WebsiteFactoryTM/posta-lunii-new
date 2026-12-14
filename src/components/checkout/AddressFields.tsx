'use client'

import type { ReactNode } from 'react'

import { REGION_COUNTRIES, type CheckoutField } from '@/lib/checkout-form'
import { HOME_COUNTRY } from '@/lib/countries'
import { BUCHAREST_SECTORS, RO_COUNTIES } from '@/lib/ro-counties'

export type AddressValues = { country: string; county: string; city: string; street: string; details: string; postalCode: string }

type FieldProps = { id: string; 'data-field': CheckoutField; 'aria-invalid'?: boolean; 'aria-describedby'?: string }

type Props = {
  values: AddressValues
  onChange: (patch: Partial<AddressValues>) => void
  fieldProps: (field: CheckoutField) => FieldProps
  errorText: (field: CheckoutField) => ReactNode
}

/**
 * Adresa poștală, comună pentru pagina de comandă și pentru contul clientului:
 * județ (România) sau stat / provincie (SUA, Canada), localitate (sector în
 * București), stradă, detalii, cod poștal. Câmpurile sunt în grila `.pl-co__grid`
 * a formularului părinte.
 */
export function AddressFields({ values, onChange, fieldProps, errorText }: Props) {
  const ro = values.country === HOME_COUNTRY
  const bucharest = ro && values.county === 'B'
  return (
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
              // Sectoarele Bucureștiului nu sunt localități: schimbarea în sau din București golește localitatea.
              onChange({ county, city: county === 'B' || values.county === 'B' ? '' : values.city })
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
            onChange={(e) => onChange({ county: e.target.value })}
          />
          {errorText('county')}
        </label>
      ) : null}
      <label className="pl-field">
        {bucharest ? 'Sector' : ro ? 'Localitate' : 'Oraș'}
        {bucharest ? (
          <select {...fieldProps('city')} name="city" value={values.city} onChange={(e) => onChange({ city: e.target.value })}>
            <option value="">Alege sectorul</option>
            {BUCHAREST_SECTORS.map((sector) => (
              <option key={sector} value={sector}>
                {sector}
              </option>
            ))}
          </select>
        ) : (
          <input {...fieldProps('city')} name="city" autoComplete="address-level2" value={values.city} onChange={(e) => onChange({ city: e.target.value })} />
        )}
        {errorText('city')}
      </label>
      <label className="pl-field pl-co__full">
        Strada și numărul
        <input {...fieldProps('street')} name="street" autoComplete="address-line1" value={values.street} onChange={(e) => onChange({ street: e.target.value })} />
        {errorText('street')}
      </label>
      <label className="pl-field">
        <span>
          Bloc, scară, etaj, apartament <span className="pl-co__optional">(dacă e cazul)</span>
        </span>
        <input {...fieldProps('details')} name="details" autoComplete="address-line2" value={values.details} onChange={(e) => onChange({ details: e.target.value })} />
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
          onChange={(e) => onChange({ postalCode: ro ? e.target.value.replace(/\D/g, '') : e.target.value })}
        />
        {errorText('postalCode')}
      </label>
    </>
  )
}
