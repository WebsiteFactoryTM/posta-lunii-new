'use client'

/**
 * Fișa clientului: „Trimite invitația în cont” — emailul „Ai acum un cont pe Poșta
 * Lunii”, trimis de mână unui singur client (`POST /api/customers/:id/invitatie`).
 * Retrimiterea cere o confirmare.
 */
import { Button, useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { useState } from 'react'

type Outcome = { status: 'sent'; sentAt: string; to: string } | { status: 'not-sent'; reason: string }

const when = (iso: string) => new Date(iso).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function AccountInvite() {
  const { id } = useDocumentInfo()
  const savedSentAt = useFormFields(([fields]) => fields['login.inviteSentAt']?.value as string | undefined)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [result, setResult] = useState<Outcome | null>(null)

  if (!id) return null
  const sentAt = result?.status === 'sent' ? result.sentAt : savedSentAt

  async function send() {
    setBusy(true)
    setConfirm(false)
    try {
      const response = await fetch(`/api/customers/${id}/invitatie`, { method: 'POST', credentials: 'include' })
      const body = (await response.json().catch(() => null)) as (Partial<Outcome> & { error?: string }) | null
      setResult(body?.status ? (body as Outcome) : { status: 'not-sent', reason: body?.error ?? `Serverul a răspuns ${response.status}.` })
    } catch {
      setResult({ status: 'not-sent', reason: 'Serverul nu a răspuns. Reîncarcă fișa înainte să încerci din nou.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pl-adm__card" style={{ marginBottom: 16 }}>
      <p className="pl-adm__muted" style={{ margin: '0 0 10px' }}>
        Clientul primește un email cu legătura spre contul lui (plicuri, plăți, facturi, adresă). Intră fără parolă, cu un cod trimis pe email.
        {sentAt ? ` Ultima invitație: ${when(sentAt)}.` : ' Nu i s-a trimis încă nicio invitație.'}
      </p>
      <div className="pl-adm__actions">
        {confirm ? (
          <>
            <span className="pl-adm__result pl-adm__result--warn">Clientul a mai primit invitația. O trimiți din nou?</span>
            <Button buttonStyle="primary" size="small" disabled={busy} onClick={send}>
              Da, retrimite
            </Button>
            <Button buttonStyle="secondary" size="small" disabled={busy} onClick={() => setConfirm(false)}>
              Renunță
            </Button>
          </>
        ) : (
          <Button buttonStyle="secondary" size="small" disabled={busy} onClick={() => (sentAt ? setConfirm(true) : send())}>
            {busy ? 'Se trimite…' : sentAt ? 'Retrimite invitația în cont' : 'Trimite invitația în cont'}
          </Button>
        )}
        {result ? (
          <span className={`pl-adm__result pl-adm__result--${result.status === 'sent' ? 'ok' : 'err'}`}>
            {result.status === 'sent' ? `Invitația a plecat la ${result.to}.` : result.reason}
          </span>
        ) : null}
      </div>
    </div>
  )
}
