import { describe, expect, it } from 'vitest'

import { newsletterMessage, renderNewsletterBody, safeHref, toTestInbox, type NewsletterContent } from './newsletter-email'

const text = (value: string, format = 0) => ({ type: 'text', text: value, format, version: 1, detail: 0, mode: 'normal', style: '' })
const el = (type: string, children: unknown[], extra: Record<string, unknown> = {}) => ({ type, children, version: 1, direction: 'ltr', format: '', indent: 0, ...extra })
const link = (url: string, label: string) => el('link', [text(label)], { fields: { url, linkType: 'custom', newTab: false } })

const body = {
  root: el('root', [
    el('heading', [text('Ediția din ianuarie')], { tag: 'h2' }),
    el('paragraph', [text('Bună! '), text('Plicul', 1), text(' <script>alert(1)</script> pleacă luni.')]),
    el('paragraph', [link('https://postalunii.ro/#preturi', 'Vezi abonamentele'), text(' și '), link('javascript:alert(1)', 'nu asta')]),
    el('list', [el('listitem', [text('stele')], { value: 1 }), el('listitem', [text('o scrisoare')], { value: 2 })], { tag: 'ul', listType: 'bullet' }),
    el('quote', [text('Luna e aproape.')]),
    { type: 'horizontalrule', version: 1 },
    el('heading', [text('Mai mic')], { tag: 'h3' }),
  ]),
}

const content: NewsletterContent = { subject: 'Noutăți din ianuarie', preheader: 'Ce e în plic', brand: 'posta-lunii', body }

describe('renderNewsletterBody', () => {
  const { html, text: plain } = renderNewsletterBody(content)

  it('HTML cu stiluri inline, fără clase și fără containerul editorului', () => {
    expect(html).toMatch(/^<h2 style="/)
    expect(html).toContain('<strong>Plicul</strong>')
    expect(html).toContain('<h3 style=')
    expect(html).toContain('<ul style=')
    expect(html).toContain('<li style="margin:0 0 6px">stele</li>')
    expect(html).toContain('<blockquote style=')
    expect(html).toContain('<hr style=')
    expect(html).not.toMatch(/class=/)
  })

  it('textul clientului e escapat, iar linkurile periculoase devin text', () => {
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('href="https://postalunii.ro/#preturi"')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('nu asta')
  })

  it('textul simplu: titluri, liste cu liniuțe, linkurile cu adresa', () => {
    expect(plain).toContain('Ediția din ianuarie\n\nBună! Plicul')
    expect(plain).toContain('Vezi abonamentele (https://postalunii.ro/#preturi) și nu asta')
    expect(plain).toContain('- stele\n- o scrisoare')
    expect(plain).toContain('„Luna e aproape.”')
    expect(plain).not.toMatch(/\n{3,}/)
  })

  it('o campanie fără conținut are text gol (nu se poate trimite)', () => {
    expect(renderNewsletterBody({ ...content, body: { root: el('root', [el('paragraph', [])]) } }).text).toBe('')
  })
})

describe('newsletterMessage', () => {
  const rendered = renderNewsletterBody(content)
  const message = newsletterMessage(content, rendered, { email: 'ana@example.com', token: 'tok_abcdefghijklmnopqrstuvwx' }, { campaignId: 7 })

  it('dezabonare dintr-un clic (RFC 8058) și link în subsol, cu tokenul clientului', () => {
    expect(message.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.+\/api\/dezabonare\?t=tok_abcdefghijklmnopqrstuvwx>$/)
    expect(message.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    expect(message.html).toContain('/dezabonare?t=tok_abcdefghijklmnopqrstuvwx')
    expect(message.text).toContain('/dezabonare?t=tok_abcdefghijklmnopqrstuvwx')
    expect(message.html).toContain('emailurile despre comenzile tale vin în continuare')
  })

  it('destinatar, expeditor după brand, subiect, preheader, eticheta campaniei', () => {
    expect(message.to).toEqual(['ana@example.com'])
    expect(message.from).toMatch(/^Poșta Lunii </)
    expect(newsletterMessage({ ...content, brand: 'posta-secreta' }, rendered, { email: 'a@b.ro', token: 'x'.repeat(32) }).from).toMatch(/^Poșta Secretă </)
    expect(message.subject).toBe('Noutăți din ianuarie')
    expect(message.html).toContain('Ce e în plic')
    expect(message.tags).toEqual([{ name: 'campaign', value: '7' }])
  })

  it('același destinatar → același mesaj (lotul retrimis e recunoscut de Resend ca dublură)', () => {
    expect(newsletterMessage(content, rendered, { email: 'ana@example.com', token: 'tok_abcdefghijklmnopqrstuvwx' }, { campaignId: 7 })).toEqual(message)
  })

  it('pe previzualizare: doar la căsuța de test, cu destinatarul în subiect', () => {
    const test = toTestInbox(message, 'test@example.org')
    expect(test.to).toEqual(['test@example.org'])
    expect(test.subject).toBe('[TEST → ana@example.com] Noutăți din ianuarie')
  })
})

describe('safeHref', () => {
  it('doar http(s), mailto și tel', () => {
    expect(safeHref('https://a.ro')).toBe('https://a.ro')
    expect(safeHref('mailto:contact@postalunii.ro')).toBe('mailto:contact@postalunii.ro')
    expect(safeHref(' JavaScript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,x')).toBeNull()
    expect(safeHref('/relativ')).toBeNull()
  })
})
