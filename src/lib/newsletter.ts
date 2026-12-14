import { randomBytes } from 'crypto'

/**
 * Newsletterul (F6): cine primește noutăți pe email și pe ce temei. Modul pur.
 *
 * Trei stări, ca la orice serviciu de email:
 * - `subscribed` — primește newsletterul;
 * - `unsubscribed` — a refuzat (la comandă, din email sau din cont), cu data;
 * - `none` — n-a fost întrebat: primește doar emailurile despre comenzile lui.
 *
 * Temeiul (`source`) se păstrează ca să putem arăta de unde vine abonarea:
 * - `checkout` — client nou pe `/comanda`, care a văzut anunțul și nu a bifat
 *   „Nu vreau” (art. 12 alin. (2) din Legea nr. 506/2004: clienți, produse
 *   similare, cu posibilitatea de a refuza la comandă și în fiecare email);
 * - `existing` — client cu o comandă plătită dinaintea checkout-ului de pe site
 *   (Payment Links, import): abonat prin decizia proprietarului (14.12.2026),
 *   cu temeiul în politica de confidențialitate și dezabonare în fiecare email;
 * - `account` — a cerut-o singur, din cont sau de pe pagina de dezabonare;
 * - `admin` — pus de mână din admin (doar la cererea clientului).
 *
 * Un refuz („Dezabonat”) nu se anulează niciodată automat.
 */

export const NEWSLETTER_STATUSES = ['subscribed', 'unsubscribed', 'none'] as const
export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number]

export const NEWSLETTER_SOURCES = ['checkout', 'existing', 'account', 'admin'] as const
export type NewsletterSource = (typeof NEWSLETTER_SOURCES)[number]

/** Alegerea de pe `/comanda`, păstrată pe comandă până la plată (clientul se creează la plată). */
export type CheckoutNewsletterChoice = 'accepted' | 'declined'

export const isNewsletterStatus = (value: unknown): value is NewsletterStatus =>
  typeof value === 'string' && (NEWSLETTER_STATUSES as readonly string[]).includes(value)

/**
 * O schimbare de stare: în ce stare trece clientul, cu ce temei, și din ce
 * stări e permisă. Condiția `from` se verifică din nou la scriere, în aceeași
 * instrucțiune SQL (`writeNewsletterStatus`): două cereri simultane (de ex. Stripe
 * trimite același eveniment de două ori) nu pot scrie una peste alta.
 */
export type NewsletterTransition = {
  status: Exclude<NewsletterStatus, 'none'>
  source?: NewsletterSource
  from: readonly NewsletterStatus[]
}

/**
 * După o comandă plătită pe site:
 * - „Nu vreau” bifat → dezabonat (refuzul se ține minte, cu data);
 * - nebifat → abonat, dar doar dacă nu fusese întrebat; un refuz anterior
 *   rămâne valabil (clientul se poate reabona din cont, dacă vrea).
 */
export const CHECKOUT_TRANSITIONS: Record<CheckoutNewsletterChoice, NewsletterTransition> = {
  accepted: { status: 'subscribed', source: 'checkout', from: ['none'] },
  declined: { status: 'unsubscribed', from: ['none', 'subscribed'] },
}

/** Comandă plătită fără alegere (Payment Links, import, primul acces în cont): clientul de dinainte de lansare. */
export const EXISTING_CUSTOMER_TRANSITION: NewsletterTransition = { status: 'subscribed', source: 'existing', from: ['none'] }

/** Schimbarea după o comandă plătită: alegerea de pe `/comanda` sau, fără ea, regula clienților existenți. */
export const paidOrderTransition = (choice: CheckoutNewsletterChoice | null | undefined): NewsletterTransition =>
  choice ? CHECKOUT_TRANSITIONS[choice] : EXISTING_CUSTOMER_TRANSITION

/** Clientul cere singur (cont, pagina de dezabonare, linkul din email). */
export const choiceTransition = (subscribe: boolean): NewsletterTransition =>
  subscribe ? { status: 'subscribed', source: 'account', from: ['none', 'unsubscribed'] } : { status: 'unsubscribed', from: ['none', 'subscribed'] }

/** Starea după o comandă plătită. `null` = nu se schimbă nimic. */
export function statusAfterPaidOrder(
  current: NewsletterStatus | null | undefined,
  choice: CheckoutNewsletterChoice | null | undefined,
): { status: NewsletterStatus; source?: NewsletterSource } | null {
  const { status, source, from } = paidOrderTransition(choice)
  if (!from.includes(current ?? 'none')) return null
  return source ? { status, source } : { status }
}

/** Tokenul din linkul de dezabonare: 192 de biți aleatori, în URL fără caractere speciale. */
export const newUnsubscribeToken = () => randomBytes(24).toString('base64url')

/** Forma tokenului (cel generat aici sau, pentru rândurile completate din SQL, 64 de caractere hex). */
export const isUnsubscribeToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(value)

/** „maria.popescu@gmail.com” → „ma•••@gmail.com”: pe pagina de dezabonare, fără să dezvăluim adresa întreagă. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@')
  if (!domain) return '•••'
  const visible = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2)
  return `${visible}•••@${domain}`
}
