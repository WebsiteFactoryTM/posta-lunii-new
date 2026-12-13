/**
 * Județele României, cu ID-urile din nomenclatorul Sameday
 * (`GET /api/geolocation/county`, citit pe 13.12.2026). Codul (`TM`) e valoarea
 * salvată pe comandă; numele cu diacritice e cel afișat; `sameday` e numele din
 * nomenclator (fără diacritice).
 */
export type RoCounty = { code: string; name: string; samedayId: number; sameday: string }

export const RO_COUNTIES: readonly RoCounty[] = [
  { code: 'AB', name: 'Alba', samedayId: 2, sameday: 'Alba' },
  { code: 'AR', name: 'Arad', samedayId: 3, sameday: 'Arad' },
  { code: 'AG', name: 'Argeș', samedayId: 4, sameday: 'Arges' },
  { code: 'BC', name: 'Bacău', samedayId: 5, sameday: 'Bacau' },
  { code: 'BH', name: 'Bihor', samedayId: 6, sameday: 'Bihor' },
  { code: 'BN', name: 'Bistrița-Năsăud', samedayId: 7, sameday: 'Bistrita-Nasaud' },
  { code: 'BT', name: 'Botoșani', samedayId: 8, sameday: 'Botosani' },
  { code: 'BR', name: 'Brăila', samedayId: 9, sameday: 'Braila' },
  { code: 'BV', name: 'Brașov', samedayId: 10, sameday: 'Brasov' },
  { code: 'B', name: 'București', samedayId: 1, sameday: 'Bucuresti' },
  { code: 'BZ', name: 'Buzău', samedayId: 11, sameday: 'Buzau' },
  { code: 'CL', name: 'Călărași', samedayId: 12, sameday: 'Calarasi' },
  { code: 'CS', name: 'Caraș-Severin', samedayId: 13, sameday: 'Caras-Severin' },
  { code: 'CJ', name: 'Cluj', samedayId: 14, sameday: 'Cluj' },
  { code: 'CT', name: 'Constanța', samedayId: 15, sameday: 'Constanta' },
  { code: 'CV', name: 'Covasna', samedayId: 16, sameday: 'Covasna' },
  { code: 'DB', name: 'Dâmbovița', samedayId: 17, sameday: 'Dambovita' },
  { code: 'DJ', name: 'Dolj', samedayId: 18, sameday: 'Dolj' },
  { code: 'GL', name: 'Galați', samedayId: 19, sameday: 'Galati' },
  { code: 'GR', name: 'Giurgiu', samedayId: 20, sameday: 'Giurgiu' },
  { code: 'GJ', name: 'Gorj', samedayId: 21, sameday: 'Gorj' },
  { code: 'HR', name: 'Harghita', samedayId: 22, sameday: 'Harghita' },
  { code: 'HD', name: 'Hunedoara', samedayId: 23, sameday: 'Hunedoara' },
  { code: 'IL', name: 'Ialomița', samedayId: 24, sameday: 'Ialomita' },
  { code: 'IS', name: 'Iași', samedayId: 25, sameday: 'Iasi' },
  { code: 'IF', name: 'Ilfov', samedayId: 26, sameday: 'Ilfov' },
  { code: 'MM', name: 'Maramureș', samedayId: 27, sameday: 'Maramures' },
  { code: 'MH', name: 'Mehedinți', samedayId: 28, sameday: 'Mehedinti' },
  { code: 'MS', name: 'Mureș', samedayId: 29, sameday: 'Mures' },
  { code: 'NT', name: 'Neamț', samedayId: 31, sameday: 'Neamt' },
  { code: 'OT', name: 'Olt', samedayId: 32, sameday: 'Olt' },
  { code: 'PH', name: 'Prahova', samedayId: 33, sameday: 'Prahova' },
  { code: 'SJ', name: 'Sălaj', samedayId: 34, sameday: 'Salaj' },
  { code: 'SM', name: 'Satu Mare', samedayId: 35, sameday: 'Satu Mare' },
  { code: 'SB', name: 'Sibiu', samedayId: 36, sameday: 'Sibiu' },
  { code: 'SV', name: 'Suceava', samedayId: 37, sameday: 'Suceava' },
  { code: 'TR', name: 'Teleorman', samedayId: 38, sameday: 'Teleorman' },
  { code: 'TM', name: 'Timiș', samedayId: 39, sameday: 'Timis' },
  { code: 'TL', name: 'Tulcea', samedayId: 40, sameday: 'Tulcea' },
  { code: 'VL', name: 'Vâlcea', samedayId: 42, sameday: 'Valcea' },
  { code: 'VS', name: 'Vaslui', samedayId: 41, sameday: 'Vaslui' },
  { code: 'VN', name: 'Vrancea', samedayId: 43, sameday: 'Vrancea' },
]

/** La București, „localitatea” este sectorul. */
export const BUCHAREST_SECTORS = ['Sectorul 1', 'Sectorul 2', 'Sectorul 3', 'Sectorul 4', 'Sectorul 5', 'Sectorul 6'] as const

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()

/** După cod (`TM`), nume (`Timiș`) sau numele din nomenclator (`Timis`). */
export function findCounty(value: string | null | undefined): RoCounty | null {
  if (!value) return null
  const key = fold(value)
  return RO_COUNTIES.find((c) => c.code.toLowerCase() === key || fold(c.name) === key || fold(c.sameday) === key) ?? null
}
