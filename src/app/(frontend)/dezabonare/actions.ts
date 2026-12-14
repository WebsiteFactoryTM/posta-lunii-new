'use server'

import { redirect, unstable_rethrow } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'

import { customerByUnsubscribeToken, setNewsletterChoice } from '@/lib/newsletter-preferences'

/**
 * Butoanele de pe `/dezabonare` (F6-1). Tokenul din link identifică clientul;
 * nu cerem conectare. Merg și fără JavaScript.
 */
async function choose(token: string, subscribe: boolean) {
  let ok = 'eroare'
  try {
    const payload = await getPayload({ config })
    const customer = await customerByUnsubscribeToken(payload, token)
    if (customer) {
      await setNewsletterChoice(payload, customer, subscribe)
      ok = subscribe ? 'abonat' : 'dezabonat'
    } else ok = 'invalid'
  } catch (error) {
    unstable_rethrow(error)
    console.error('[posta-lunii] dezabonare: alegerea nu a putut fi salvată', error)
  }
  redirect(`/dezabonare?${new URLSearchParams({ t: token, ok })}`)
}

export async function unsubscribeAction(token: string) {
  await choose(token, false)
}

export async function resubscribeAction(token: string) {
  await choose(token, true)
}
