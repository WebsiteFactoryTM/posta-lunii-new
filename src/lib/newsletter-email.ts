import {
  convertLexicalToHTML,
  LinebreakHTMLConverter,
  TextHTMLConverter,
  type HTMLConverter,
  type HTMLConverters,
} from '@payloadcms/richtext-lexical/html'
import type { SerializedAutoLinkNode, SerializedLinkNode } from '@payloadcms/richtext-lexical'
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'

import { BRANDS, C, EMAIL_FROM_ADDRESS, escapeHtml, layout, SANS, SERIF, TEXT_FOOTER } from './email'
import { COMPANY } from './legal'
import { absoluteUrl } from './site'

/**
 * Emailul unei campanii de newsletter (F6): conținutul din editorul din admin,
 * transformat în HTML cu stiluri inline (ca să arate la fel în Gmail, Outlook
 * și pe telefon) și în text simplu, în cadrul comun al emailurilor site-ului.
 *
 * Conținutul se transformă o singură dată pe campanie (`renderNewsletterBody`);
 * fiecare destinatar primește doar linkul lui de dezabonare
 * (`newsletterMessage`). Mesajul unui destinatar e mereu același pentru aceeași
 * campanie: un lot retrimis la Resend cu aceeași cheie e recunoscut ca dublură.
 */

export type NewsletterBrand = keyof typeof BRANDS

export type NewsletterContent = {
  subject: string
  preheader?: string | null
  brand?: NewsletterBrand | null
  body: unknown
}

export type RenderedNewsletter = { html: string; text: string }

/** Ce primește Resend pentru un destinatar (câmpurile API-ului `POST /emails`). */
export type NewsletterMessage = {
  from: string
  to: string[]
  reply_to: string
  subject: string
  html: string
  text: string
  headers: Record<string, string>
  tags?: Array<{ name: string; value: string }>
}

/** Tokenul din emailurile de probă: pagina de dezabonare îl recunoaște și nu schimbă nimic. */
export const TEST_UNSUBSCRIBE_TOKEN = 'proba'

const SAFE_URL = /^(https?:\/\/|mailto:|tel:)/i

/** Doar linkuri web, email și telefon; restul (de ex. `javascript:`) devine text. */
export const safeHref = (url: unknown): string | null => {
  const value = typeof url === 'string' ? url.trim() : ''
  return SAFE_URL.test(value) ? value : null
}

type Node = { type?: string; children?: Node[]; text?: string; tag?: string; listType?: string; fields?: { url?: string } }

const brandColor = (brand: NewsletterBrand) => BRANDS[brand].color

function emailConverters(brand: NewsletterBrand): HTMLConverters {
  const color = brandColor(brand)
  const textStyle = `font:16px/1.6 ${SANS};color:${C.ink}`
  const link: HTMLConverter<SerializedLinkNode | SerializedAutoLinkNode> = ({ node, nodesToHTML }) => {
    const children = nodesToHTML({ nodes: node.children }).join('')
    const href = safeHref(node.fields?.url)
    return href ? `<a href="${escapeHtml(href)}" style="color:${C.moonInk};text-decoration:underline">${children}</a>` : children
  }
  return {
    ...TextHTMLConverter,
    ...LinebreakHTMLConverter,
    tab: ' ',
    paragraph: ({ node, nodesToHTML }) => {
      const children = nodesToHTML({ nodes: node.children }).join('')
      return `<p style="margin:0 0 16px;${textStyle}">${children || '&nbsp;'}</p>`
    },
    heading: ({ node, nodesToHTML }) => {
      const children = nodesToHTML({ nodes: node.children }).join('')
      return node.tag === 'h3'
        ? `<h3 style="margin:24px 0 10px;font:600 17px/1.35 ${SERIF};color:${color}">${children}</h3>`
        : `<h2 style="margin:28px 0 12px;font:600 21px/1.3 ${SERIF};color:${color}">${children}</h2>`
    },
    link,
    autolink: link,
    list: ({ node, nodesToHTML }) => {
      const tag = node.tag === 'ol' ? 'ol' : 'ul'
      return `<${tag} style="margin:0 0 16px;padding:0 0 0 24px;${textStyle}">${nodesToHTML({ nodes: node.children }).join('')}</${tag}>`
    },
    listitem: ({ node, nodesToHTML }) => {
      const nested = node.children.some((child: Node) => child.type === 'list')
      return `<li style="margin:0 0 6px${nested ? ';list-style-type:none' : ''}">${nodesToHTML({ nodes: node.children }).join('')}</li>`
    },
    quote: ({ node, nodesToHTML }) =>
      `<blockquote style="margin:0 0 16px;padding:4px 0 4px 16px;border-left:3px solid ${C.moon};font:italic 17px/1.6 ${SERIF};color:${C.muted}">${nodesToHTML({ nodes: node.children }).join('')}</blockquote>`,
    horizontalrule: `<hr style="border:0;border-top:1px solid ${C.line};margin:24px 0">`,
    // Orice altceva (n-ar trebui să existe: editorul campaniei nu îl permite) nu apare în email.
    unknown: '',
  }
}

/** Textul simplu al conținutului: titlurile pe rând propriu, listele cu liniuțe, linkurile cu adresa. */
function plainText(nodes: Node[] | undefined, depth = 0): string {
  return (nodes ?? [])
    .map((node) => {
      switch (node.type) {
        case 'text':
          return node.text ?? ''
        case 'linebreak':
          return '\n'
        case 'tab':
          return ' '
        case 'link':
        case 'autolink': {
          const label = plainText(node.children, depth)
          const href = safeHref(node.fields?.url)
          return href && href !== label ? `${label} (${href.replace(/^mailto:/i, '')})` : label
        }
        case 'paragraph':
        case 'heading':
          return `${plainText(node.children, depth)}\n\n`
        case 'quote':
          return `„${plainText(node.children, depth).trim()}”\n\n`
        case 'list': {
          const items = (node.children ?? []).map((item, index) => {
            const nested = item.children?.some((child) => child.type === 'list')
            const inner = plainText(item.children, depth + 1).trimEnd()
            if (nested) return inner
            return `${'  '.repeat(depth)}${node.tag === 'ol' ? `${index + 1}.` : '-'} ${inner}`
          })
          return `${items.join('\n')}\n${depth ? '' : '\n'}`
        }
        case 'horizontalrule':
          return '—\n\n'
        default:
          return plainText(node.children, depth)
      }
    })
    .join('')
}

/** Conținutul campaniei, o singură dată pe campanie. */
export function renderNewsletterBody(content: NewsletterContent): RenderedNewsletter {
  const brand = content.brand ?? 'posta-lunii'
  const data = content.body as SerializedEditorState
  const html = convertLexicalToHTML({ data, converters: emailConverters(brand), disableContainer: true, disableIndent: true, disableTextAlign: true })
  const root = (content.body as { root?: Node } | null)?.root
  const text = plainText(root?.children).replace(/\n{3,}/g, '\n\n').trim()
  return { html, text }
}

const BRAND_NAMES: Record<NewsletterBrand, string> = { 'posta-lunii': 'Poșta Lunii', 'posta-secreta': 'Poșta Secretă' }

/** Expeditorul newsletterului: `NEWSLETTER_FROM` (recomandat: un subdomeniu separat), altfel cel al site-ului. */
export const newsletterFrom = (brand: NewsletterBrand) => `${BRAND_NAMES[brand]} <${process.env.NEWSLETTER_FROM?.trim() || EMAIL_FROM_ADDRESS}>`

export const unsubscribePageUrl = (token: string) => absoluteUrl(`/dezabonare?${new URLSearchParams({ t: token })}`)
/** Pentru antetul `List-Unsubscribe` (RFC 8058): Gmail și Yahoo trimit aici un POST, fără să deschidă pagina. */
export const oneClickUnsubscribeUrl = (token: string) => absoluteUrl(`/api/dezabonare?${new URLSearchParams({ t: token })}`)

/** Mesajul pentru un destinatar: conținutul campaniei + subsolul cu dezabonarea + antetele de dezabonare. */
export function newsletterMessage(
  content: NewsletterContent,
  rendered: RenderedNewsletter,
  recipient: { email: string; token: string },
  options: { campaignId?: number | string } = {},
): NewsletterMessage {
  const brand = content.brand ?? 'posta-lunii'
  const name = BRAND_NAMES[brand]
  const unsubscribe = unsubscribePageUrl(recipient.token)
  const footerNote = `Primești acest email pentru că ești client ${escapeHtml(name)}.<br><a href="${escapeHtml(unsubscribe)}" style="color:${C.moonInk}">Dezabonează-te de la noutăți</a> — emailurile despre comenzile tale vin în continuare.<br><br>`
  const html = layout({
    title: content.subject,
    preheader: content.preheader?.trim() || '',
    body: rendered.html,
    brand,
    showTitle: false,
    footerNote,
  })
  const text = [
    rendered.text,
    '',
    '—',
    `Primești acest email pentru că ești client ${name}.`,
    `Dezabonare de la noutăți: ${unsubscribe}`,
  ].join('\n')
  return {
    from: newsletterFrom(brand),
    to: [recipient.email],
    reply_to: COMPANY.email,
    subject: content.subject,
    html,
    text: text + TEXT_FOOTER,
    headers: {
      'List-Unsubscribe': `<${oneClickUnsubscribeUrl(recipient.token)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    ...(options.campaignId != null ? { tags: [{ name: 'campaign', value: String(options.campaignId) }] } : {}),
  }
}

/** Pe previzualizare (`lib/email-test-mode.ts`): totul la căsuța de test, cu destinatarul inițial în subiect. */
export function toTestInbox(message: NewsletterMessage, inbox: string): NewsletterMessage {
  return { ...message, to: [inbox], subject: `[TEST → ${message.to.join(', ')}] ${message.subject}` }
}
