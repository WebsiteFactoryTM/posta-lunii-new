'use server'

import { redirect, unstable_rethrow } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import { ownedOrder } from '@/lib/account'
import { changeDelivery } from '@/lib/account-delivery'
import { requestLoginCode, verifyLoginCode } from '@/lib/account-login'
import { accountEnabled, currentCustomer, endSession, startSession } from '@/lib/account-session'
import { cancelSubscription, cardUpdateUrl, extendSubscription, isCancelReason, resumeSubscription, type AccountResult } from '@/lib/account-subscription'
import { cleanEmail, CODE_LENGTH, isEmail, normalizeCode, RESEND_COOLDOWN_SECONDS, safeNextPath } from '@/lib/account-token'
import { parseCheckoutForm, type CheckoutErrors } from '@/lib/checkout-form'
import { setNewsletterChoice } from '@/lib/newsletter-preferences'

/**
 * Acțiunile contului (F4). Fiecare verifică pe server: contul e pornit, clientul
 * e conectat, comanda e a lui. Nimic din browser nu e luat de bun.
 */

// ---------------------------------------------------------------------------
// Conectarea (F4-1)
// ---------------------------------------------------------------------------

export type LoginState =
  | { step: 'email'; email: string; error?: string }
  | { step: 'code'; email: string; error?: string; notice?: string; resendIn: number; code?: string }

const SERVER_ERROR = 'Ceva nu a mers. Încearcă din nou peste un minut.'

export async function loginAction(prev: LoginState, form: FormData): Promise<LoginState> {
  if (!accountEnabled()) return { step: 'email', email: '', error: 'Contul nu este disponibil încă.' }
  const intent = form.get('intent')
  const email = cleanEmail(form.get('email'))
  const next = safeNextPath(form.get('dupa'))
  try {
    if (intent === 'change') return { step: 'email', email }
    if (!isEmail(email)) return { step: 'email', email, error: 'Scrie adresa de email cu care ai comandat.' }
    const payload = await getPayload({ config })

    if (intent === 'verify') {
      const code = normalizeCode(form.get('code'))
      if (code.length !== CODE_LENGTH) return { step: 'code', email, resendIn: 0, error: `Codul are ${CODE_LENGTH} cifre.` }
      const result = await verifyLoginCode(payload, email, code)
      if (result.status === 'ok') {
        await startSession(result.customerId, result.version)
        redirect(next ?? '/cont')
      }
      if (result.status === 'expired') return { step: 'code', email, resendIn: 0, error: 'Codul a expirat sau a fost încercat de prea multe ori. Cere un cod nou.' }
      return {
        step: 'code',
        email,
        resendIn: 0,
        error: result.attemptsLeft ? `Codul nu e corect. Mai poți încerca de ${result.attemptsLeft === 1 ? 'o dată' : `${result.attemptsLeft} ori`}.` : 'Codul nu e corect.',
      }
    }

    // Trimite (sau retrimite) codul.
    const sent = await requestLoginCode(payload, email, { next })
    switch (sent.status) {
      case 'sent':
        return { step: 'code', email, resendIn: RESEND_COOLDOWN_SECONDS, notice: prev.step === 'code' ? 'Ți-am trimis un cod nou.' : undefined }
      case 'cooldown':
        return { step: 'code', email, resendIn: sent.retryInSeconds, notice: 'Ți-am trimis deja un cod acum câteva clipe. Verifică emailul (și dosarul Spam).' }
      case 'limited': {
        const error = 'Ai cerut prea multe coduri. Încearcă din nou peste o oră sau scrie-ne.'
        return prev.step === 'code' ? { step: 'code', email, resendIn: 0, error } : { step: 'email', email, error }
      }
      default:
        return { step: 'email', email, error: 'Nu am putut trimite emailul acum. Încearcă din nou peste un minut.' }
    }
  } catch (error) {
    unstable_rethrow(error)
    console.error('[posta-lunii] cont: conectarea a eșuat', error)
    return prev.step === 'code' ? { ...prev, error: SERVER_ERROR } : { step: 'email', email, error: SERVER_ERROR }
  }
}

export async function logoutAction() {
  await endSession(await currentCustomer())
  redirect('/cont?iesit=1')
}

// ---------------------------------------------------------------------------
// Acțiunile pe o comandă
// ---------------------------------------------------------------------------

export type ActionState = { error: string | null }

/** Clientul conectat și comanda lui; altfel înapoi la conectare. */
async function context(reference: string) {
  if (!accountEnabled()) redirect('/')
  const customer = await currentCustomer()
  if (!customer) redirect('/cont')
  const payload = await getPayload({ config })
  const order = await ownedOrder(payload, customer, reference)
  if (!order) redirect('/cont')
  return { payload, customer, order }
}

/** Operația pe abonament; o eroare neprevăzută devine un mesaj, nu o pagină de eroare. */
async function safely(reference: string, op: () => Promise<AccountResult>): Promise<AccountResult> {
  try {
    return await op()
  } catch (error) {
    unstable_rethrow(error)
    console.error(`[posta-lunii] cont: acțiunea pe ${reference} a eșuat`, error)
    return { ok: false, error: 'Nu am putut face schimbarea acum. Încearcă din nou peste câteva minute sau scrie-ne și te ajutăm.' }
  }
}

const done = (ok: string, reference: string) => redirect(`/cont?${new URLSearchParams({ ok, comanda: reference })}#${reference}`)

export async function cancelAction(reference: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const { payload, order } = await context(reference)
  const reason = form.get('reason')
  const comment = String(form.get('comment') ?? '').trim().slice(0, 1000)
  const result = await safely(reference, () => cancelSubscription(payload, order, isCancelReason(reason) ? reason : null, comment))
  if (!result.ok) return { error: result.error }
  done('anulat', reference)
  return { error: null }
}

export async function resumeAction(reference: string, _prev: ActionState): Promise<ActionState> {
  const { payload, order } = await context(reference)
  const result = await safely(reference, () => resumeSubscription(payload, order))
  if (!result.ok) return { error: result.error }
  done('reluat', reference)
  return { error: null }
}

export async function extendAction(reference: string, _prev: ActionState): Promise<ActionState> {
  const { payload, order } = await context(reference)
  const result = await safely(reference, () => extendSubscription(payload, order))
  if (!result.ok) return { error: result.error }
  done('prelungit', reference)
  return { error: null }
}

export async function cardAction(reference: string, _prev: ActionState): Promise<ActionState> {
  const { payload, customer, order } = await context(reference)
  const url = await cardUpdateUrl(payload, customer, order)
  if (!url) return { error: 'Nu am putut deschide acum pagina pentru card. Încearcă din nou peste câteva minute sau scrie-ne.' }
  redirect(url)
}

export type DeliveryState = { status: 'idle' } | { status: 'invalid'; errors: CheckoutErrors; message?: string } | { status: 'error'; message: string }

export async function deliveryAction(reference: string, _prev: DeliveryState, form: FormData): Promise<DeliveryState> {
  const { payload, order } = await context(reference)
  let atCourier = false
  try {
    const { country, method, name, phone, county, city, street, details, postalCode, lockerId } = parseCheckoutForm(form)
    const result = await changeDelivery(payload, order, { country, method, name, phone, county, city, street, details, postalCode, lockerId })
    if (!result.ok) return { status: 'invalid', errors: result.errors, message: result.message }
    atCourier = Boolean(result.awbNote)
  } catch (error) {
    unstable_rethrow(error)
    console.error(`[posta-lunii] cont: schimbarea livrării ${reference} a eșuat`, error)
    return { status: 'error', message: 'Nu am putut salva adresa acum. Încearcă din nou peste un minut sau scrie-ne.' }
  }
  done(atCourier ? 'livrare-awb' : 'livrare', reference)
  return { status: 'idle' }
}

// ---------------------------------------------------------------------------
// Noutăți pe email (F6-1)
// ---------------------------------------------------------------------------

/** „Vreau să primesc noutăți” / „Nu mai vreau noutăți”: alegerea clientului, cu data ei (temei: cererea lui). */
export async function newsletterAction(subscribe: boolean, _prev: ActionState): Promise<ActionState> {
  if (!accountEnabled()) redirect('/')
  const customer = await currentCustomer()
  if (!customer) redirect('/cont')
  try {
    const payload = await getPayload({ config })
    await setNewsletterChoice(payload, customer, subscribe)
  } catch (error) {
    unstable_rethrow(error)
    console.error('[posta-lunii] cont: alegerea despre noutăți nu a putut fi salvată', error)
    return { error: 'Nu am putut salva alegerea acum. Încearcă din nou peste un minut.' }
  }
  redirect(`/cont?ok=${subscribe ? 'noutati-da' : 'noutati-nu'}#noutati`)
}
