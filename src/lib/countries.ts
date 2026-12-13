/**
 * Țările în care livrăm (D-16): România, toate țările Europei — nu doar
 * Uniunea Europeană —, Canada și Statele Unite. În afara României plicul pleacă
 * doar prin Poșta Română, cu transport internațional (vezi `pricing.ts`).
 *
 * Rusia și Belarus nu sunt incluse: serviciile poștale către ele sunt limitate.
 * Turcia, Georgia, Armenia și Azerbaidjan (transcontinentale) nu sunt incluse
 * deocamdată. Lista se schimbă doar aici; serverul refuză orice altă țară.
 *
 * Modul pur: folosit și în browser, și pe server.
 */

export const HOME_COUNTRY = 'RO'

export const COUNTRIES = {
  RO: 'România',
  AL: 'Albania',
  AD: 'Andorra',
  AT: 'Austria',
  BE: 'Belgia',
  BA: 'Bosnia și Herțegovina',
  BG: 'Bulgaria',
  CZ: 'Cehia',
  CY: 'Cipru',
  HR: 'Croația',
  DK: 'Danemarca',
  CH: 'Elveția',
  EE: 'Estonia',
  FI: 'Finlanda',
  FR: 'Franța',
  DE: 'Germania',
  GR: 'Grecia',
  IE: 'Irlanda',
  IS: 'Islanda',
  IT: 'Italia',
  XK: 'Kosovo',
  LV: 'Letonia',
  LI: 'Liechtenstein',
  LT: 'Lituania',
  LU: 'Luxemburg',
  MK: 'Macedonia de Nord',
  MT: 'Malta',
  MD: 'Republica Moldova',
  MC: 'Monaco',
  ME: 'Muntenegru',
  NO: 'Norvegia',
  NL: 'Țările de Jos',
  PL: 'Polonia',
  PT: 'Portugalia',
  GB: 'Regatul Unit',
  SM: 'San Marino',
  RS: 'Serbia',
  SK: 'Slovacia',
  SI: 'Slovenia',
  ES: 'Spania',
  SE: 'Suedia',
  UA: 'Ucraina',
  HU: 'Ungaria',
  VA: 'Vatican',
  CA: 'Canada',
  US: 'Statele Unite ale Americii',
} as const

export type CountryCode = keyof typeof COUNTRIES

export const isCountry = (value: unknown): value is CountryCode =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(COUNTRIES, value)

export const countryName = (code: string) => (isCountry(code) ? COUNTRIES[code] : code)

/** Pentru liste de selecție: România prima, apoi restul alfabetic. */
export const COUNTRY_OPTIONS = (Object.entries(COUNTRIES) as Array<[CountryCode, string]>)
  .filter(([code]) => code !== HOME_COUNTRY)
  .sort(([, a], [, b]) => a.localeCompare(b, 'ro'))
  .reduce<Array<{ code: CountryCode; name: string }>>((list, [code, name]) => [...list, { code, name }], [
    { code: HOME_COUNTRY, name: COUNTRIES.RO },
  ])
