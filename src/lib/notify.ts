import type { Payload } from 'payload'

import { COMPANY } from './legal'
import { ADMIN_EMAIL, adminNoticeEmail, type AdminNotice, type Email } from './email'

/**
 * Trimite o notificare la `ADMIN_EMAIL` (D-19). Nu aruncă niciodată: o
 * notificare nereușită nu are voie să strice acțiunea care a produs-o (o plată
 * înregistrată, o anulare). Eșecul se scrie doar în log.
 */
export async function notifyAdmin(payload: Payload, notice: AdminNotice): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) {
    payload.logger.info(`[posta-lunii] notificare admin (fără RESEND_API_KEY, netrimisă): ${notice.title} — ${notice.intro}`)
    return false
  }
  try {
    await payload.sendEmail({ to: ADMIN_EMAIL, ...adminNoticeEmail(notice) })
    return true
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] notificarea „${notice.title}” nu a plecat`)
    return false
  }
}

export const orderAdminPath = (orderId: number | string) => `/admin/collections/orders/${orderId}`

/** Email către client, cu aceleași reguli: fără Resend doar se scrie în log; un eșec nu aruncă. */
export async function notifyCustomer(
  payload: Payload,
  to: string | null | undefined,
  email: Email,
  what: string,
  attachments?: Array<{ filename: string; content: Buffer }>,
): Promise<boolean> {
  if (!to) return false
  if (!process.env.RESEND_API_KEY) {
    payload.logger.info(`[posta-lunii] email client (fără RESEND_API_KEY, netrimis): ${email.subject}`)
    return false
  }
  try {
    await payload.sendEmail({ to, replyTo: COMPANY.email, ...email, ...(attachments?.length ? { attachments } : {}) })
    return true
  } catch (error) {
    payload.logger.error({ err: error }, `[posta-lunii] emailul „${what}” către client nu a plecat`)
    return false
  }
}
