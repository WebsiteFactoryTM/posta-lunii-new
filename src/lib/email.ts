/**
 * Emailurile trimise de site (prin Resend): un cadru comun, în culorile
 * Poștei Lunii, și conținutul fiecărui mesaj. HTML simplu, cu tabele și stiluri
 * inline, ca să arate la fel în Gmail, Outlook și pe telefon.
 */

import { COMPANY, WITHDRAWAL_HREF } from './legal'
import { orderDeadline } from './order-deadline'
import { postaSecretaPlanByVariant } from './posta-secreta-plans'
import { absoluteUrl } from './site'
import { checkoutOnsite } from './site-texts'

/** Adresa de expeditor. Domeniul trebuie verificat în Resend (Domains). */
export const EMAIL_FROM_ADDRESS = process.env.EMAIL_FROM || 'contact@postalunii.ro'
export const EMAIL_FROM_NAME = 'Poșta Lunii'
/** Unde ajung notificările pentru administrator (comenzi noi, retrageri). */
export const ADMIN_EMAIL = process.env.ADMIN_EMAIL || COMPANY.email

export type Email = { subject: string; html: string; text: string }

export const C = {
  paper: '#f6f0e4',
  card: '#fbf7ee',
  line: '#dccbae',
  ink: '#2a2a33',
  muted: '#5b5561',
  night: '#1b1836',
  moon: '#d4a857',
  moonInk: '#7a5a17',
}

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export const SERIF = "Georgia, 'Times New Roman', serif"
export const SANS = "'Helvetica Neue', Arial, sans-serif"

const p = (html: string) =>
  `<p style="margin:0 0 16px;font:16px/1.6 ${SANS};color:${C.ink}">${html}</p>`

const h2 = (text: string) =>
  `<h2 style="margin:28px 0 12px;font:600 18px/1.3 ${SERIF};color:${C.night}">${escapeHtml(text)}</h2>`

/** Tabel „etichetă — valoare”; valorile sunt text simplu (escapate aici). */
function details(rows: Array<[string, string | null | undefined]>) {
  const body = rows
    .filter(([, value]) => value)
    .map(
      ([label, value]) =>
        `<tr><td style="padding:8px 16px 8px 0;vertical-align:top;font:14px/1.5 ${SANS};color:${C.muted};white-space:nowrap">${escapeHtml(label)}</td><td style="padding:8px 0;vertical-align:top;font:15px/1.5 ${SANS};color:${C.ink}">${escapeHtml(value!).replace(/\n/g, '<br>')}</td></tr>`,
    )
    .join('')
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;border-top:1px solid ${C.line};border-bottom:1px solid ${C.line}">${body}</table>`
}

const textDetails = (rows: Array<[string, string | null | undefined]>) =>
  rows
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n')

const button = (href: string, label: string, colors: { bg: string; fg: string } = { bg: C.moon, fg: C.ink }) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:${colors.bg};border-radius:999px"><a href="${href}" style="display:inline-block;padding:12px 24px;font:600 15px ${SANS};color:${colors.fg};text-decoration:none">${escapeHtml(label)}</a></td></tr></table>`

/** Antetul și nota din subsol diferă între Poșta Lunii și Poșta Secretă; restul cadrului e comun. */
export const BRANDS = {
  'posta-lunii': {
    href: '/',
    mark: '☾ Poșta Lunii',
    color: C.night,
    note: 'Din fiecare plic, 15 lei merg către Adăpostul Speranța.<br>',
  },
  'posta-secreta': { href: '/posta-secreta', mark: '✉ Poșta Secretă', color: '#566848', note: '' },
} as const

/**
 * Cadrul comun: antet cu numele, cardul cu conținut, subsol cu datele firmei.
 * Newsletterul (F6) pune titlul în conținut (`showTitle: false`) și adaugă în
 * subsol de ce primește clientul emailul și linkul de dezabonare (`footerNote`).
 */
export function layout({
  title,
  preheader,
  body,
  brand = 'posta-lunii',
  showTitle = true,
  footerNote = '',
}: {
  title: string
  preheader: string
  body: string
  brand?: keyof typeof BRANDS
  showTitle?: boolean
  footerNote?: string
}) {
  const b = BRANDS[brand]
  return `<!doctype html>
<html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${C.paper}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding:0 0 20px;text-align:center">
      <a href="${absoluteUrl(b.href)}" style="font:italic 600 26px ${SERIF};color:${b.color};text-decoration:none">${b.mark}</a>
    </td></tr>
    <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:32px 28px">
      ${showTitle ? `<h1 style="margin:0 0 20px;font:600 24px/1.25 ${SERIF};color:${b.color}">${escapeHtml(title)}</h1>` : ''}
      ${body}
    </td></tr>
    <tr><td style="padding:24px 8px 0;text-align:center;font:12px/1.6 ${SANS};color:${C.muted}">
      ${footerNote}
      ${b.note}
      ${escapeHtml(COMPANY.name)} · CUI ${COMPANY.cui} · ${escapeHtml(COMPANY.address)}<br>
      <a href="mailto:${COMPANY.email}" style="color:${C.moonInk}">${COMPANY.email}</a> ·
      <a href="${absoluteUrl('/termeni-si-conditii')}" style="color:${C.moonInk}">Termeni</a> ·
      <a href="${absoluteUrl('/politica-de-confidentialitate')}" style="color:${C.moonInk}">Confidențialitate</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`
}

export const TEXT_FOOTER = `\n\n—\nPoșta Lunii · ${COMPANY.name} · CUI ${COMPANY.cui}\n${COMPANY.address}\n${COMPANY.email}`

const formatMoney = (value: number, currency: string) =>
  new Intl.NumberFormat('ro-RO', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value)

export const formatDateTime = (date: Date) =>
  new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Bucharest' }).format(date)

// ---------------------------------------------------------------------------
// Comenzi
// ---------------------------------------------------------------------------

export type OrderEmailData = {
  reference: string
  variant: 'lunar' | 'anual-recurent' | 'anual-integral' | null
  variantName: string
  amount: number
  currency: string
  name?: string | null
  email?: string | null
  phone?: string | null
  shippingAddress?: string | null
  createdAt: Date
  stripeSessionId: string
  livemode: boolean
  /** Comenzile de pe site: metoda de livrare („Sameday, la easybox”). */
  delivery?: string | null
  /** Transportul încasat acum, în lei (0 = gratuit). */
  shippingAmount?: number | null
  discount?: { code: string; amount: number } | null
  /** La abonament: cât se retrage în lunile următoare, dacă se știe sigur. */
  monthlyAmount?: number
}

/** Rândurile de livrare, transport și reducere (doar pentru comenzile de pe site). */
function deliveryRows(order: OrderEmailData): Array<[string, string | null | undefined]> {
  if (!order.delivery) return []
  const rows: Array<[string, string | null | undefined]> = [
    ['Livrare', `${order.delivery} — ${order.shippingAmount ? formatMoney(order.shippingAmount, order.currency) : 'gratuită'}`],
  ]
  if (order.discount) rows.push(['Reducere', `${order.discount.code}: −${formatMoney(order.discount.amount, order.currency)}`])
  return rows
}

/** Ce urmează, pe înțelesul clientului, după varianta cumpărată (conform Termenilor). */
function nextSteps(order: OrderEmailData): string[] {
  const delivery =
    'Plicul fiecărei luni pleacă spre tine la finalul lunii precedente, ca să ajungă la începutul lunii ediției. Dacă ai comandat după ce ediția curentă a fost expediată, primul tău plic pleacă la următoarea expediere.'
  switch (order.variant) {
    case 'lunar':
      return ['Primești ediția lunii următoare, o singură dată, fără alte plăți.', delivery]
    case 'anual-integral':
      return [
        'Ai plătit integral abonamentul de 12 luni: primești 12 ediții consecutive, începând cu ediția lunii următoare. Abonamentul se încheie automat și nu se reînnoiește.',
        delivery,
      ]
    case 'anual-recurent':
      return [
        order.monthlyAmount !== undefined && order.monthlyAmount !== order.amount
          ? `Abonamentul tău de 12 luni se plătește lunar: ${formatMoney(order.amount, order.currency)} acum, apoi ${formatMoney(order.monthlyAmount, order.currency)} retrași automat de pe card, la aceeași dată a fiecărei luni, 12 plăți în total.`
          : order.discount
            ? `Abonamentul tău de 12 luni se plătește lunar: ${formatMoney(order.amount, order.currency)} acum, apoi plata lunară retrasă automat de pe card, la aceeași dată a fiecărei luni, 12 plăți în total.`
            : `Abonamentul tău de 12 luni se plătește lunar: ${formatMoney(order.amount, order.currency)} acum, apoi aceeași sumă retrasă automat de pe card, la aceeași dată a fiecărei luni, 12 plăți în total.`,
        checkoutOnsite()
          ? `Poți anula oricând, fără penalități, din contul tău de pe site sau scriindu-ne la ${COMPANY.email}, înainte de data următoarei plăți.`
          : `Poți anula oricând, fără penalități, scriindu-ne la ${COMPANY.email}, înainte de data următoarei plăți.`,
        delivery,
      ]
    default:
      return [delivery]
  }
}

/** Contul de pe site (F4), cu emailul completat; doar cu checkout-ul de pe site pornit. */
const accountLinkFor = (email: string | null | undefined) =>
  checkoutOnsite() ? absoluteUrl(`/cont${email ? `?${new URLSearchParams({ email })}` : ''}`) : null
const ACCOUNT_PITCH = 'Vezi ce plic urmează, urmărește coletul, schimbă adresa și descarcă facturile din contul tău de pe site. Intri fără parolă, cu un cod primit pe email.'

export function orderCustomerEmail(order: OrderEmailData): Email {
  const account = accountLinkFor(order.email)
  const firstName = order.name?.trim().split(/\s+/)[0]
  const greeting = firstName ? `Bună, ${escapeHtml(firstName)},` : 'Bună,'
  const steps = nextSteps(order)
  const rows: Array<[string, string | null | undefined]> = [
    ['Comanda', order.reference],
    ['Varianta', order.variantName],
    ['Plătit acum', formatMoney(order.amount, order.currency)],
    ...deliveryRows(order),
    ['Data', formatDateTime(order.createdAt)],
    ['Livrare la', order.shippingAddress],
  ]

  const html = layout({
    title: 'Mulțumim! Comanda ta e confirmată',
    preheader: `Comanda ${order.reference}: ${order.variantName}, ${formatMoney(order.amount, order.currency)}.`,
    body: [
      p(greeting),
      p(
        'Îți mulțumim că ai ales Poșta Lunii. Plata a fost confirmată, iar plicurile tale încep curând drumul prin poștă. Iar 15 lei din fiecare plic merg către animalele din Adăpostul Speranța. 🐾',
      ),
      details(rows),
      h2('Ce urmează'),
      steps.map((step) => p(escapeHtml(step))).join(''),
      p(
        `Dacă adresa de livrare de mai sus nu e corectă, răspunde la acest email cât mai repede și o corectăm înainte de expediere.`,
      ),
      h2('Dreptul de retragere'),
      p(
        `Te poți retrage din contract în 14 zile de la primirea primului plic, fără să ne spui motivul. Cel mai simplu, din formularul de pe site:`,
      ),
      button(absoluteUrl(WITHDRAWAL_HREF), 'Formularul de retragere'),
      ...(account ? [h2('Contul tău'), p(escapeHtml(ACCOUNT_PITCH)), button(account, 'Intră în cont')] : []),
      p(`Chitanța plății îți vine separat, de la Stripe. Pentru orice întrebare, răspunde la acest email.`),
      p(`Cu drag,<br>Adina, de la Poșta Lunii`),
    ].join(''),
  })

  const text = [
    `${firstName ? `Bună, ${firstName},` : 'Bună,'}`,
    '',
    'Îți mulțumim că ai ales Poșta Lunii. Plata a fost confirmată.',
    '',
    textDetails(rows),
    '',
    'Ce urmează:',
    ...steps.map((step) => `- ${step}`),
    '',
    'Dacă adresa de livrare nu e corectă, răspunde la acest email cât mai repede.',
    '',
    `Dreptul de retragere: 14 zile de la primirea primului plic. Formular: ${absoluteUrl(WITHDRAWAL_HREF)}`,
    '',
    ...(account ? [`Contul tău: ${ACCOUNT_PITCH} ${account}`, ''] : []),
    'Cu drag,\nAdina, de la Poșta Lunii',
  ].join('\n')

  return { subject: `Comanda ta Poșta Lunii e confirmată (${order.reference})`, html, text: text + TEXT_FOOTER }
}

export function orderAdminEmail(order: OrderEmailData, adminUrl: string): Email {
  const rows: Array<[string, string | null | undefined]> = [
    ['Comanda', order.reference],
    ['Varianta', order.variantName],
    ['Încasat', formatMoney(order.amount, order.currency)],
    ...deliveryRows(order),
    ['Data', formatDateTime(order.createdAt)],
    ['Nume', order.name],
    ['Email', order.email],
    ['Telefon', order.phone],
    ['Adresa de livrare', order.shippingAddress],
    ['Sesiune Stripe', order.stripeSessionId],
    ['Mod', order.livemode ? 'Live' : 'TEST (Stripe test mode)'],
  ]
  const title = `Comandă nouă: ${order.variantName}`
  const html = layout({
    title,
    preheader: `${order.name ?? 'Client nou'} · ${formatMoney(order.amount, order.currency)}`,
    body: [
      p('A intrat o comandă nouă pe site.'),
      details(rows),
      button(adminUrl, 'Vezi comanda în admin'),
      p(
        `<span style="font-size:14px;color:${C.muted}">Plățile lunare următoare ale abonamentelor nu generează comenzi noi; le vezi în Stripe.</span>`,
      ),
    ].join(''),
  })
  return {
    subject: `[Poșta Lunii] Comandă nouă — ${order.variantName}, ${formatMoney(order.amount, order.currency)}`,
    html,
    text: `A intrat o comandă nouă.\n\n${textDetails(rows)}\n\nAdmin: ${adminUrl}`,
  }
}

// ---------------------------------------------------------------------------
// Comenzi Poșta Secretă (produsele Stripe cu metadata `linie: posta-secreta`)
// ---------------------------------------------------------------------------

/**
 * Unde își schimbă clientul adresa sau își oprește abonamentul: linkul de
 * autentificare al portalului de clienți Stripe (Settings → Billing → Customer
 * portal → „Link”). Fără el, trimitem la adresa de contact.
 */
const CUSTOMER_PORTAL_URL = process.env.STRIPE_CUSTOMER_PORTAL_URL || ''

const MONTHS_RO = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie']

/** Luna primului plic, cu anul: „decembrie 2026”. Același termen ca pe site (order-deadline.ts). */
function firstEditionLabel(createdAt: Date) {
  const { editionMonth } = orderDeadline(createdAt)
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: 'numeric' }).formatToParts(createdAt)
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const month = Number(parts.find((part) => part.type === 'month')?.value) - 1
  const editionIndex = MONTHS_RO.indexOf(editionMonth)
  return `${editionMonth} ${editionIndex < month ? year + 1 : year}`
}

/** „55 lei”, „660 lei” — fără zecimale inutile. */
const formatLei = (value: number) => `${new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(value)} lei`

const secretProductName = (order: OrderEmailData) => postaSecretaPlanByVariant(order.variant)?.name ?? order.variantName

export function postaSecretaCustomerEmail(order: OrderEmailData): Email {
  const firstName = order.name?.trim().split(/\s+/)[0]
  const product = secretProductName(order)
  // Cu checkout-ul de pe site, schimbările se fac din cont (F4); altfel, din portalul Stripe sau pe email.
  const manageUrl = accountLinkFor(order.email) ?? CUSTOMER_PORTAL_URL
  const portal = manageUrl
    ? `<a href="${escapeHtml(manageUrl)}" style="color:#566848">${escapeHtml(manageUrl)}</a>`
    : `<a href="mailto:${COMPANY.email}" style="color:#566848">${COMPANY.email}</a>`
  const portalText = manageUrl || COMPANY.email
  const when = 'plicurile lunii următoare pleacă prin Poșta Română în ultima săptămână a lunii curente.'
  const rows: Array<[string, string | null | undefined]> = [
    ['Ce ai ales', product],
    ...deliveryRows(order),
    ['Dosarul secret pleacă spre', order.shippingAddress],
    ['Când', when],
  ]
  const tips = (link: string) => [
    'De obicei, plicul ajunge direct în cutia poștală. Uneori poștașul te poate suna sau poate lăsa un aviz, iar plicul se ridică de la oficiul poștal de care aparții.',
    `Dacă vrei să schimbi adresa sau să oprești abonamentul, o poți face oricând de aici: ${link}`,
    'Pentru orice întrebare, răspunde la acest email.',
  ]
  const intro =
    'Îți mulțumesc! Comanda ta a ajuns la Oficiul Poștal al Pădurii Fermecate, iar Vivi a notat deja în registru un nou Ajutor al Poștei Secrete.'
  // Datele comenzii și dreptul de retragere: confirmarea pe suport durabil cerută de lege.
  const legal = `Comanda ${order.reference} · plătit ${formatMoney(order.amount, order.currency)} · ${formatDateTime(order.createdAt)}. Chitanța plății îți vine separat, de la Stripe. Te poți retrage din contract în 14 zile de la primirea primului plic, fără să ne spui motivul:`

  const html = layout({
    brand: 'posta-secreta',
    title: 'Bun venit în Poșta Secretă!',
    preheader: `${product} · Vivi a notat deja în registru un nou Ajutor al Poștei Secrete.`,
    body: [
      p(firstName ? `Bună, ${escapeHtml(firstName)},` : 'Bună,'),
      p(intro),
      details(rows),
      p('Câteva lucruri bune de știut:'),
      // Textele sunt fixe; doar linkul portalului e HTML (escapat mai sus).
      `<ul style="margin:0 0 16px;padding-left:20px">${tips(portal)
        .map((tip) => `<li style="margin:0 0 8px;font:16px/1.6 ${SANS};color:${C.ink}">${tip}</li>`)
        .join('')}</ul>`,
      p(
        `Cu drag,<br>Adina<br>Poșta Secretă · Scrisori din Pădurea Fermecată<br><a href="${absoluteUrl('/')}" style="color:#566848">postalunii.ro</a>`,
      ),
      `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid ${C.line};font:13px/1.6 ${SANS};color:${C.muted}">${escapeHtml(legal)} <a href="${absoluteUrl(WITHDRAWAL_HREF)}" style="color:${C.muted}">formularul de retragere</a>.</p>`,
    ].join(''),
  })

  const text = [
    firstName ? `Bună, ${firstName},` : 'Bună,',
    '',
    intro,
    '',
    `Ce ai ales: ${product}`,
    ...(order.shippingAddress ? [`Dosarul secret pleacă spre: ${order.shippingAddress.replace(/\n/g, ', ')}`] : []),
    `Când: ${when}`,
    '',
    'Câteva lucruri bune de știut:',
    ...tips(portalText).map((tip) => `• ${tip}`),
    '',
    'Cu drag,\nAdina\nPoșta Secretă · Scrisori din Pădurea Fermecată\npostalunii.ro',
    '',
    `${legal} ${absoluteUrl(WITHDRAWAL_HREF)}`,
  ].join('\n')

  return { subject: 'Bun venit în Poșta Secretă! ✉️', html, text: text + TEXT_FOOTER }
}

export function postaSecretaAdminEmail(order: OrderEmailData, adminUrl: string): Email {
  const product = secretProductName(order)
  const buyer = [order.name, order.email].filter(Boolean).join(', ')
  const rows: Array<[string, string | null | undefined]> = [
    ['Produs', `${product} (${formatLei(order.amount)})`],
    ...deliveryRows(order),
    ['Adresa de livrare', order.shippingAddress],
    ['Telefon', order.phone],
    ['Cumpărător', buyer],
    ['Primul plic', firstEditionLabel(order.createdAt)],
    ['Comanda', order.reference],
    ['Mod', order.livemode ? 'Live' : 'TEST (Stripe test mode)'],
  ]
  const html = layout({
    brand: 'posta-secreta',
    title: `Comandă nouă Poșta Secretă: ${product}`,
    preheader: `${order.name ?? 'Client nou'} · ${formatLei(order.amount)}`,
    body: [
      details(rows),
      button(adminUrl, 'Vezi comanda în admin', { bg: '#566848', fg: '#ffffff' }),
      p(
        `<span style="font-size:14px;color:${C.muted}">Plățile lunare următoare ale abonamentelor nu generează comenzi noi; le vezi în Stripe.</span>`,
      ),
    ].join(''),
  })
  return {
    subject: `Comandă nouă Poșta Secretă: ${product}`,
    html,
    text: `${textDetails(rows)}\n\nAdmin: ${adminUrl}`,
  }
}

// ---------------------------------------------------------------------------
// Retrageri din contract
// ---------------------------------------------------------------------------

export type WithdrawalEmailData = {
  reference: string
  submittedAt: string
  name: string
  email: string
  productLabel: string
  contract: string
  address?: string
  message?: string
}

const withdrawalRows = (w: WithdrawalEmailData): Array<[string, string | null | undefined]> => [
  ['Număr de înregistrare', w.reference],
  ['Primită la', w.submittedAt],
  ['Nume', w.name],
  ['Email', w.email],
  ['Produs', w.productLabel],
  ['Identificarea comenzii', w.contract],
  ['Adresa de livrare', w.address],
  ['Mențiuni', w.message],
]

export function withdrawalCustomerEmail(w: WithdrawalEmailData): Email {
  const rows = withdrawalRows(w)
  const html = layout({
    title: 'Am primit declarația ta de retragere',
    preheader: `Număr de înregistrare ${w.reference}`,
    body: [
      p(`Bună, ${escapeHtml(w.name)},`),
      p('Am primit declarația ta de retragere din contract. Acest email este confirmarea de primire.'),
      details(rows),
      p(
        'Îți returnăm toate sumele primite pentru produsele la care te-ai retras, cu aceeași metodă de plată, în cel mult 14 zile de la data de mai sus. Dacă ai primit deja plicuri, te rugăm să le trimiți înapoi în cel mult 14 zile; îți scriem adresa de retur.',
      ),
      p('Pentru orice întrebare, răspunde la acest email.'),
      p('Cu drag,<br>Poșta Lunii'),
    ].join(''),
  })
  return {
    subject: `Confirmare retragere din contract — ${w.reference}`,
    html,
    text:
      `Bună, ${w.name},\n\nAm primit declarația ta de retragere din contract. Acest email este confirmarea de primire.\n\n${textDetails(rows)}\n\n` +
      'Îți returnăm toate sumele primite, cu aceeași metodă de plată, în cel mult 14 zile. Dacă ai primit deja plicuri, te rugăm să le trimiți înapoi în cel mult 14 zile; îți scriem adresa de retur.\n\nCu drag,\nPoșta Lunii' +
      TEXT_FOOTER,
  }
}

export function withdrawalAdminEmail(w: WithdrawalEmailData, adminUrl: string): Email {
  const rows = withdrawalRows(w)
  const html = layout({
    title: 'Retragere nouă din contract',
    preheader: `${w.name} · ${w.reference}`,
    body: [
      p('A fost trimisă o declarație de retragere prin site. Rambursarea trebuie făcută în cel mult 14 zile.'),
      details(rows),
      button(adminUrl, 'Vezi cererea în admin'),
    ].join(''),
  })
  return {
    subject: `[Poșta Lunii] Retragere nouă din contract — ${w.reference}`,
    html,
    text: `A fost trimisă o declarație de retragere prin site.\n\n${textDetails(rows)}\n\nAdmin: ${adminUrl}`,
  }
}

// ---------------------------------------------------------------------------
// Notificări pentru administrator (D-19): anulări, plăți eșuate, schimbări de
// adresă, rambursări, facturi neemise. Un singur șablon pentru toate.
// ---------------------------------------------------------------------------

export type AdminNotice = {
  /** Titlul, scurt: „Abonament anulat”. Apare și în subiect. */
  title: string
  /** O frază despre ce s-a întâmplat. */
  intro: string
  rows: Array<[string, string | null | undefined]>
  /** Calea din admin, ex. `/admin/collections/orders/12`. */
  adminPath?: string
}

export function adminNoticeEmail(notice: AdminNotice): Email {
  const adminUrl = notice.adminPath ? absoluteUrl(notice.adminPath) : null
  const html = layout({
    title: notice.title,
    preheader: notice.intro,
    body: [p(escapeHtml(notice.intro)), details(notice.rows), adminUrl ? button(adminUrl, 'Deschide în admin') : ''].join(''),
  })
  return {
    subject: `[Poșta Lunii] ${notice.title}`,
    html,
    text: `${notice.intro}\n\n${textDetails(notice.rows)}${adminUrl ? `\n\nAdmin: ${adminUrl}` : ''}`,
  }
}

// ---------------------------------------------------------------------------
// Abonament încheiat după 12 plăți (D-23) — către client
// ---------------------------------------------------------------------------

export type SubscriptionEndedData = {
  name?: string | null
  reference: string
  line: 'posta-lunii' | 'posta-secreta'
  payments: number
  lastEdition?: string | null
}

export function subscriptionCompletedEmail(data: SubscriptionEndedData): Email {
  const secret = data.line === 'posta-secreta'
  const product = secret ? 'Poșta Secretă' : 'Poșta Lunii'
  // Înainte de lansare `/comanda` nu există: linkul duce la prețuri.
  const again = absoluteUrl(checkoutOnsite() ? `/comanda?linie=${data.line}&varianta=anual-recurent` : secret ? '/posta-secreta#preturi' : '/#preturi')
  const hello = data.name ? `Dragă ${data.name.split(' ')[0]},` : 'Bună,'
  const title = `Abonamentul tău ${product} s-a încheiat`
  const intro = `Ai fost alături de noi ${data.payments} luni, iar abonamentul ${data.reference} s-a încheiat, așa cum era stabilit. Nu se mai retrage nimic de pe card.`
  const last = data.lastEdition ? `Ultimul tău plic este cel din ${data.lastEdition}; dacă nu a ajuns încă, e pe drum.` : null
  const invite = `Dacă ți-a fost drag să primești ${secret ? 'scrisorile' : 'plicurile'}, poți continua oricând, cu un nou abonament de 12 luni.`
  const html = layout({
    title,
    preheader: intro,
    brand: secret ? 'posta-secreta' : 'posta-lunii',
    body: [p(escapeHtml(hello)), p(escapeHtml(intro)), last ? p(escapeHtml(last)) : '', p(escapeHtml(invite)), button(again, 'Vreau să continui'), p('Îți mulțumim că ai citit împreună cu noi.')].join(''),
  })
  return {
    subject: `${title} — mulțumim!`,
    html,
    text: [hello, intro, last, invite, `Continuă aici: ${again}`, 'Îți mulțumim că ai citit împreună cu noi.'].filter(Boolean).join('\n\n') + TEXT_FOOTER,
  }
}

// ---------------------------------------------------------------------------
// Factura plății (F3-4) — către client, cu PDF-ul atașat
// ---------------------------------------------------------------------------

export type InvoiceEmailData = {
  name?: string | null
  reference: string
  line: 'posta-lunii' | 'posta-secreta'
  kind: 'initial' | 'renewal'
  sequence?: number | null
  amount: number
  series: string
  number: string
}

export function invoiceEmail(data: InvoiceEmailData): Email {
  const secret = data.line === 'posta-secreta'
  const product = secret ? 'Poșta Secretă' : 'Poșta Lunii'
  const hello = data.name ? `Dragă ${data.name.split(' ')[0]},` : 'Bună,'
  const invoice = `${data.series} ${data.number}`
  const renewal = data.kind === 'renewal'
  const title = renewal ? `Plata lunară ${product} a fost confirmată` : `Factura pentru comanda ${data.reference}`
  const intro = renewal
    ? `Am primit plata lunară${data.sequence ? ` nr. ${data.sequence} din 12` : ''} pentru abonamentul ${data.reference}: ${formatLei(data.amount)}. Plicul acestei luni e în pregătire.`
    : `Îți mulțumim pentru comandă! Îți trimitem factura pentru plata de ${formatLei(data.amount)}.`
  const html = layout({
    title,
    preheader: `Factura ${invoice} e atașată.`,
    brand: secret ? 'posta-secreta' : 'posta-lunii',
    body: [p(escapeHtml(hello)), p(escapeHtml(intro)), details([['Comanda', data.reference], ['Factura', invoice], ['Suma', formatLei(data.amount)]]), p('Factura e atașată acestui email, în format PDF.')].join(''),
  })
  return {
    subject: renewal ? `${title} — factura ${invoice}` : `${title} (${invoice})`,
    html,
    text: [hello, intro, textDetails([['Comanda', data.reference], ['Factura', invoice], ['Suma', formatLei(data.amount)]]), 'Factura e atașată acestui email, în format PDF.'].join('\n\n') + TEXT_FOOTER,
  }
}

// ---------------------------------------------------------------------------
// Contul clientului (F4) — către client
// ---------------------------------------------------------------------------

const hello = (name?: string | null) => {
  const first = name?.trim().split(/\s+/)[0]
  return first ? `Bună, ${first},` : 'Bună,'
}
const productName = (line: 'posta-lunii' | 'posta-secreta') => (line === 'posta-secreta' ? 'Poșta Secretă' : 'Poșta Lunii')
const brandOf = (line: 'posta-lunii' | 'posta-secreta') => (line === 'posta-secreta' ? 'posta-secreta' : 'posta-lunii') as keyof typeof BRANDS
const muted = (html: string) => `<p style="margin:0 0 16px;font:14px/1.6 ${SANS};color:${C.muted}">${html}</p>`
const ACCOUNT_URL = () => absoluteUrl('/cont')

/** Codul de conectare (F4-1). Codul stă și în subiect: se vede direct în notificarea de pe telefon. */
export function loginCodeEmail(data: { code: string; link: string; minutes: number; name?: string | null }): Email {
  const codeBox = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px"><tr><td style="padding:14px 22px;border-radius:12px;background:${C.paper};border:1px solid ${C.line};font:600 30px/1 ${SANS};letter-spacing:8px;color:${C.night}">${escapeHtml(data.code)}</td></tr></table>`
  const html = layout({
    title: 'Codul tău de conectare',
    preheader: `Codul este ${data.code}. E valabil ${data.minutes} minute.`,
    body: [
      p(escapeHtml(hello(data.name))),
      p('Folosește acest cod ca să intri în contul tău Poșta Lunii:'),
      codeBox,
      p(`Codul e valabil ${data.minutes} minute și se poate folosi o singură dată. Sau intră direct de aici:`),
      button(data.link, 'Intră în cont'),
      muted('Dacă nu ai cerut tu acest cod, poți ignora emailul: fără cod, nimeni nu poate intra în contul tău.'),
    ].join(''),
  })
  return {
    subject: `${data.code} este codul tău de conectare — Poșta Lunii`,
    html,
    text: [hello(data.name), `Codul tău de conectare: ${data.code}`, `E valabil ${data.minutes} minute și se poate folosi o singură dată.`, `Sau intră direct: ${data.link}`, 'Dacă nu ai cerut tu acest cod, poți ignora emailul.'].join('\n\n') + TEXT_FOOTER,
  }
}

export type AccountSubscriptionData = {
  name?: string | null
  reference: string
  line: 'posta-lunii' | 'posta-secreta'
}

/** Anularea din cont (F4-4): ce urmează, limpede. */
export function subscriptionCanceledEmail(data: AccountSubscriptionData & { endsOn: string | null; lastEdition: string | null }): Email {
  const product = productName(data.line)
  const title = `Abonamentul tău ${product} a fost anulat`
  const intro = data.endsOn
    ? `Am înregistrat anularea abonamentului ${data.reference}. Nu se mai retrage nimic de pe card în ${data.endsOn}.`
    : `Am înregistrat anularea abonamentului ${data.reference}. Nu se mai retrage nimic de pe card.`
  const last = data.lastEdition ? `Plicurile deja plătite îți vin în continuare; ultimul este cel din ${data.lastEdition}.` : 'Plicurile deja plătite îți vin în continuare.'
  const back = data.endsOn ? `Te-ai răzgândit? Până pe ${data.endsOn} poți relua abonamentul din cont, dintr-un click.` : 'Te-ai răzgândit? Ne poți scrie oricând.'
  const html = layout({
    title,
    preheader: intro,
    brand: brandOf(data.line),
    body: [p(escapeHtml(hello(data.name))), p(escapeHtml(intro)), p(escapeHtml(last)), p(escapeHtml(back)), button(ACCOUNT_URL(), 'Contul meu'), p('Îți mulțumim că ai fost alături de noi.')].join(''),
  })
  return { subject: title, html, text: [hello(data.name), intro, last, back, `Contul tău: ${ACCOUNT_URL()}`].join('\n\n') + TEXT_FOOTER }
}

/** „Reia abonamentul” (anularea retrasă din cont). */
export function subscriptionResumedEmail(data: AccountSubscriptionData & { nextPayment: string | null }): Email {
  const product = productName(data.line)
  const title = `Abonamentul tău ${product} continuă`
  const intro = `Anularea abonamentului ${data.reference} a fost retrasă: plicurile vin mai departe, ca până acum.${data.nextPayment ? ` Următoarea plată lunară: ${data.nextPayment}.` : ''}`
  const html = layout({ title, preheader: intro, brand: brandOf(data.line), body: [p(escapeHtml(hello(data.name))), p(escapeHtml(intro)), button(ACCOUNT_URL(), 'Contul meu'), p('Ne bucurăm că rămâi!')].join('') })
  return { subject: title, html, text: [hello(data.name), intro, `Contul tău: ${ACCOUNT_URL()}`].join('\n\n') + TEXT_FOOTER }
}

/** „Vreau să continui” (F4-6): încă 12 luni pe același card. */
export function subscriptionExtendedEmail(data: AccountSubscriptionData & { months: number; monthly: number | null; fromEdition: string; toEdition: string }): Email {
  const product = productName(data.line)
  const title = `Mai stăm împreună ${data.months} luni`
  const intro = `Abonamentul ${data.reference} continuă cu încă ${data.months} plicuri, din ${data.fromEdition} până în ${data.toEdition}.`
  const pay = data.monthly
    ? `Plata rămâne lunară, ${formatLei(data.monthly)}, de pe același card, la aceeași dată a lunii. Poți anula oricând din cont.`
    : 'Plata rămâne lunară, de pe același card, la aceeași dată a lunii. Poți anula oricând din cont.'
  const html = layout({
    title,
    preheader: intro,
    brand: brandOf(data.line),
    body: [p(escapeHtml(hello(data.name))), p(`Ce bucurie că rămâi cu ${escapeHtml(product)}! ${escapeHtml(intro)}`), p(escapeHtml(pay)), button(ACCOUNT_URL(), 'Contul meu'), p('Cu drag,<br>Adina')].join(''),
  })
  return { subject: `${title} — ${product}`, html, text: [hello(data.name), `Ce bucurie că rămâi cu ${product}! ${intro}`, pay, `Contul tău: ${ACCOUNT_URL()}`, 'Cu drag,\nAdina'].join('\n\n') + TEXT_FOOTER }
}

/**
 * Reamintirea dinaintea ultimei luni (D-23, F4-6): caldă, cu un singur buton.
 * La abonament, butonul duce în cont (prelungire dintr-un click); la integral,
 * la o comandă nouă.
 */
export function renewalReminderEmail(data: AccountSubscriptionData & { email: string; variant: 'anual-recurent' | 'anual-integral'; lastEdition: string; monthly?: number | null }): Email {
  const product = productName(data.line)
  const subscription = data.variant === 'anual-recurent'
  const url = subscription
    ? absoluteUrl(`/cont/comanda/${encodeURIComponent(data.reference)}/continua?${new URLSearchParams({ email: data.email })}`)
    : absoluteUrl(`/comanda?linie=${data.line}&varianta=anual-integral`)
  const title = 'Urmează ultimul tău plic'
  const intro = `Au trecut aproape 12 luni de când ți-am trimis primul plic ${product}. Ultimul din acest abonament este cel din ${data.lastEdition}, iar după el abonamentul se încheie singur${subscription ? ', fără alte plăți' : ''}.`
  const thanks = 'Îți mulțumim din suflet că ai citit, ai scris și ai visat împreună cu noi în tot acest timp.'
  const invite = subscription
    ? `Dacă vrei să continuăm, apasă butonul de mai jos: abonamentul merge mai departe cu încă 12 plicuri, pe același card${data.monthly ? `, cu ${formatLei(data.monthly)} pe lună` : ''}, fără să completezi nimic din nou. Poți anula oricând din cont.`
    : 'Dacă vrei să continuăm, poți comanda încă 12 luni de aici:'
  const html = layout({
    title,
    preheader: `Ultimul plic al abonamentului tău este cel din ${data.lastEdition}.`,
    brand: brandOf(data.line),
    body: [p(escapeHtml(hello(data.name))), p(escapeHtml(intro)), p(escapeHtml(thanks)), p(escapeHtml(invite)), button(url, 'Vreau să continui'), muted('Dacă nu faci nimic, abonamentul se încheie după ultimul plic, așa cum am stabilit.'), p('Cu drag,<br>Adina')].join(''),
  })
  return {
    subject: `Urmează ultimul tău plic ${product}`,
    html,
    text: [hello(data.name), intro, thanks, invite, `Vreau să continui: ${url}`, 'Dacă nu faci nimic, abonamentul se încheie după ultimul plic.', 'Cu drag,\nAdina'].join('\n\n') + TEXT_FOOTER,
  }
}

/** Adresa schimbată din cont (F4-3): confirmare, și alarmă dacă nu a fost clientul. */
export function deliveryChangedEmail(data: AccountSubscriptionData & { delivery: string; address: string; awbNote: string | null }): Email {
  const title = 'Adresa de livrare a fost schimbată'
  const intro = `Plicurile comenzii ${data.reference} pleacă de acum aici:`
  const rows: Array<[string, string | null]> = [
    ['Livrare', data.delivery],
    ['Adresa', data.address],
  ]
  const html = layout({
    title,
    preheader: `${data.delivery}: ${data.address.split('\n')[0]}`,
    brand: brandOf(data.line),
    body: [
      p(escapeHtml(hello(data.name))),
      p(escapeHtml(intro)),
      details(rows),
      data.awbNote ? p(escapeHtml(data.awbNote)) : '',
      muted(`Nu ai schimbat tu adresa? Scrie-ne imediat la <a href="mailto:${COMPANY.email}" style="color:${C.moonInk}">${COMPANY.email}</a>.`),
    ].join(''),
  })
  return { subject: `${title} — ${data.reference}`, html, text: [hello(data.name), intro, textDetails(rows), data.awbNote, `Nu ai schimbat tu adresa? Scrie-ne la ${COMPANY.email}.`].filter(Boolean).join('\n\n') + TEXT_FOOTER }
}

/**
 * „Contul tău” (F4-5): invitația în cont, trimisă de mână din fișa clientului (`lib/account-invite.ts`).
 * `subscriber: false` (client fără abonament în curs): fără rândurile despre abonament.
 */
export function accountInviteEmail(data: { name?: string | null; email: string; subscriber?: boolean }): Email {
  const subscriber = data.subscriber !== false
  const url = absoluteUrl(`/cont?${new URLSearchParams({ email: data.email })}`)
  const title = 'Ai acum un cont pe Poșta Lunii'
  const intro = 'Ți-am pregătit un loc unde găsești tot ce ține de plicurile tale:'
  const items = [
    'plicurile trimise și cele care urmează, cu urmărirea coletului;',
    'plățile și facturile, gata de descărcat;',
    `adresa de livrare, pe care o poți schimba oricând${subscriber ? ';' : '.'}`,
    ...(subscriber ? ['abonamentul: îl poți anula sau prelungi dintr-un click.'] : []),
  ]
  const list = `<ul style="margin:0 0 20px;padding-left:20px;font:16px/1.6 ${SANS};color:${C.ink}">${items.map((item) => `<li style="margin:0 0 6px">${escapeHtml(item)}</li>`).join('')}</ul>`
  const how = `Nu ai nevoie de parolă: intri cu adresa ${data.email}, iar noi îți trimitem un cod pe email.`
  const html = layout({
    title,
    preheader: 'Plicurile, plățile, facturile și adresa ta, într-un singur loc.',
    body: [p(escapeHtml(hello(data.name))), p(escapeHtml(intro)), list, p(escapeHtml(how)), button(url, 'Intră în cont'), ...(subscriber ? [muted('Abonamentul tău merge mai departe exact ca până acum: nu trebuie să faci nimic.')] : []), p('Cu drag,<br>Adina, de la Poșta Lunii')].join(''),
  })
  return {
    subject: title,
    html,
    text: [hello(data.name), intro, items.map((item) => `- ${item}`).join('\n'), how, `Intră în cont: ${url}`, ...(subscriber ? ['Abonamentul tău merge mai departe exact ca până acum.'] : []), 'Cu drag,\nAdina, de la Poșta Lunii'].join('\n\n') + TEXT_FOOTER,
  }
}
