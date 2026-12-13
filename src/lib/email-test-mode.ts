import type { PayloadEmailAdapter, SendEmailOptions } from 'payload'

/**
 * Emailurile pe previzualizare (Vercel Preview, F5-2). Previzualizarea lucrează
 * pe ramura `dev` a bazei, o copie a producției cu emailurile clienților reali:
 * acolo **niciun email nu pleacă spre destinatarul lui**. Toate merg la
 * `EMAIL_TEST_INBOX`, cu destinatarii inițiali în subiect; fără această adresă
 * nu pleacă nimic. În producție (`VERCEL_ENV=production`, fără
 * `EMAIL_TEST_INBOX`) nu se schimbă nimic.
 */
export const emailTestMode = () => process.env.VERCEL_ENV === 'preview' || Boolean(process.env.EMAIL_TEST_INBOX?.trim())

type Recipients = SendEmailOptions['to']

function addresses(value: Recipients): string[] {
  if (!value) return []
  const items = Array.isArray(value) ? value : [value]
  return items.flatMap((item) => (typeof item === 'string' ? item.split(',') : [item.address])).map((a) => a.trim()).filter(Boolean)
}

/** Mesajul trimis la căsuța de test: un singur destinatar, cei inițiali în subiect. */
export function redirectToTestInbox(message: SendEmailOptions, inbox: string): SendEmailOptions {
  const original = [...addresses(message.to), ...addresses(message.cc), ...addresses(message.bcc)]
  return {
    ...message,
    to: inbox,
    cc: undefined,
    bcc: undefined,
    subject: `[TEST → ${original.join(', ') || 'fără destinatar'}] ${message.subject ?? ''}`,
  }
}

export function withTestInbox<T>(adapter: PayloadEmailAdapter<T>): PayloadEmailAdapter<T> {
  if (!emailTestMode()) return adapter
  return (args) => {
    const inner = adapter(args)
    return {
      ...inner,
      sendEmail: async (message) => {
        const inbox = process.env.EMAIL_TEST_INBOX?.trim()
        // Aruncă: apelanții tratează eroarea ca „emailul nu a plecat” (nu îl marchează trimis).
        if (!inbox) throw new Error(`Previzualizare fără EMAIL_TEST_INBOX: emailul „${message.subject ?? ''}” nu a plecat.`)
        return inner.sendEmail(redirectToTestInbox(message, inbox))
      },
    }
  }
}
