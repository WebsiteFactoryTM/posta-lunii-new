/**
 * Paginile a căror adresă poate purta date personale sau un secret (emailul și
 * codul de conectare în `/cont?email=…&cod=…`, tokenul din `/dezabonare?t=…`).
 * Adresa lor completă nu ajunge la Google, Meta sau Vercel Analytics.
 */
export const isPrivatePath = (pathname: string) => /^\/(cont|dezabonare)(\/|$)/.test(pathname)

/** Adresa fără parametri și fără fragment, pentru statistici. */
export function withoutQuery(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url.split(/[?#]/)[0]
  }
}
