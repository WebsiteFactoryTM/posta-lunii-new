/**
 * Cererea de AWB Sameday — modul pur: primește datele deja rezolvate și întoarce
 * corpul cererii. Nu atinge rețeaua. Portat din PetZaniverse
 * (`src/lib/carriers/sameday/awb.ts`), unde formatul e verificat în producție.
 *
 * - Corpul este `application/x-www-form-urlencoded`, cu notația cu paranteze
 *   (`awbRecipient[name]`, `parcels[0][weight]`). Trimis ca JSON, `POST /api/awb`
 *   răspunde cu erori de validare pe câmpuri care sunt, de fapt, acolo.
 * - Localitatea și județul se trimit ca **ID-uri Sameday** (`city`, `county`).
 *   Varianta text (`cityString`) nu e validată de curier — `estimate-cost`
 *   acceptă și „Timisoaraxx” —, deci ar lăsa curierul să ghicească. ID-urile se
 *   rezolvă la emitere (`resolveCity` din `sameday.ts`), din localitatea scrisă
 *   de client și județul ales din listă.
 * - Fără ramburs: comenzile sunt plătite online.
 */

/** Tipurile de colet din SDK-ul Sameday. */
export const PACKAGE_TYPE = { parcel: 0, envelope: 1, large: 2 } as const

export type PackageType = keyof typeof PACKAGE_TYPE

/** Cine plătește transportul: 1 = clientul contului, adică noi. */
const AWB_PAYMENT_CLIENT = 1

/** Sub asta Sameday refuză coletul. */
export const MIN_WEIGHT_KG = 0.1

export type SamedayRecipient = {
  name: string
  phone: string
  email?: string | null
  address: string
  /** ID-ul localității în nomenclatorul Sameday. */
  cityId: number
  /** ID-ul județului în nomenclatorul Sameday. */
  countyId: number
  postalCode?: string | null
}

export type SamedayAwbInput = {
  pickupPointId: number
  serviceId: number
  packageType: PackageType
  weightKg: number
  recipient: SamedayRecipient
  /** Easybox: ID-ul lockerului. */
  lockerId?: number | null
  /** Numărul comenzii și ediția — se regăsesc în listele curierului. */
  reference: string
  observation?: string | null
}

export class SamedayAwbValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SamedayAwbValidationError'
  }
}

/** Valorile `undefined` se sar; obiectele și listele se scriu cu paranteze. */
function appendField(form: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined) return
  if (value === null) {
    form.append(key, '')
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => appendField(form, `${key}[${index}]`, item))
    return
  }
  if (typeof value === 'object') {
    for (const [name, nested] of Object.entries(value as Record<string, unknown>)) appendField(form, `${key}[${name}]`, nested)
    return
  }
  form.append(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
}

/** Telefonul în forma pe care o așteaptă curierul: doar cifre, cu `+` în față dacă exista. */
export function normalizePhone(phone: string): string {
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  return trimmed.startsWith('+') ? `+${digits}` : digits
}

/** Problemele care opresc cererea înainte să plece, în română, ca să poată fi corectate. */
export function awbProblems(input: SamedayAwbInput): string[] {
  const problems: string[] = []
  const r = input.recipient
  if (!input.pickupPointId) problems.push('lipsește punctul de ridicare (SAMEDAY_PICKUP_POINT_ID)')
  if (!input.serviceId) problems.push('lipsește serviciul Sameday')
  if (!r.name?.trim()) problems.push('destinatarul nu are nume')
  if (normalizePhone(r.phone ?? '').replace('+', '').length < 9) problems.push('destinatarul nu are un telefon valid')
  if (!r.cityId) problems.push('lipsește localitatea (ID Sameday)')
  if (!r.countyId) problems.push('lipsește județul (ID Sameday)')
  if (!r.address?.trim()) problems.push('lipsește adresa')
  if (!(input.weightKg >= MIN_WEIGHT_KG)) problems.push(`greutatea trebuie să fie cel puțin ${MIN_WEIGHT_KG} kg`)
  return problems
}

/** Corpul lui `POST /api/awb`. */
export function buildAwbForm(input: SamedayAwbInput): URLSearchParams {
  const problems = awbProblems(input)
  if (problems.length) throw new SamedayAwbValidationError(`AWB incomplet: ${problems.join('; ')}.`)

  const r = input.recipient
  const weight = Math.round(input.weightKg * 1000) / 1000
  const form = new URLSearchParams()

  appendField(form, 'pickupPoint', input.pickupPointId)
  appendField(form, 'packageType', PACKAGE_TYPE[input.packageType])
  appendField(form, 'packageNumber', 1)
  appendField(form, 'packageWeight', weight)
  appendField(form, 'service', input.serviceId)
  appendField(form, 'awbPayment', AWB_PAYMENT_CLIENT)
  appendField(form, 'cashOnDelivery', 0)
  appendField(form, 'cashOnDeliveryReturns', 1)
  appendField(form, 'insuredValue', 0)
  appendField(form, 'thirdPartyPickup', 0)
  appendField(form, 'awbRecipient', {
    name: r.name.trim(),
    phoneNumber: normalizePhone(r.phone),
    personType: 0,
    city: r.cityId,
    county: r.countyId,
    address: r.address.trim(),
    ...(r.postalCode ? { postalCode: r.postalCode.trim() } : {}),
    ...(r.email ? { email: r.email.trim() } : {}),
  })
  appendField(form, 'parcels', [{ weight }])
  appendField(form, 'clientInternalReference', input.reference)
  if (input.observation) appendField(form, 'observation', input.observation)
  if (input.lockerId) appendField(form, 'lockerLastMile', input.lockerId)

  return form
}
