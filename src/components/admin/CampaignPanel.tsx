'use client'

/**
 * Panoul unei campanii de newsletter (F6): câți destinatari, proba, trimiterea
 * cu progres, oprirea și reluarea. Nu calculează nimic: afișează ce răspunde
 * serverul (`/api/newsletter/:id/...`). Proba și trimiterea folosesc campania
 * salvată, deci cu modificări nesalvate butoanele nu apar.
 */
import { Button, useDocumentInfo, useFormModified } from '@payloadcms/ui'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { CampaignProgress } from '@/lib/newsletter-send'

import './admin.css'

type Reply = { ok?: boolean; error?: string; count?: number; total?: number; to?: string; dryRun?: boolean }

async function call(id: number | string, action: string, method: 'GET' | 'POST' = 'POST'): Promise<Reply & Partial<CampaignProgress>> {
  try {
    const response = await fetch(`/api/newsletter/${id}/${action}`, { method, credentials: 'include', cache: 'no-store' })
    const body = (await response.json().catch(() => null)) as (Reply & Partial<CampaignProgress>) | null
    if (!body) return { ok: false, error: `Serverul a răspuns ${response.status}.` }
    return response.ok ? body : { ...body, ok: false, error: body.error ?? `Serverul a răspuns ${response.status}.` }
  } catch {
    return { ok: false, error: 'Serverul nu a răspuns. Verifică conexiunea și încearcă din nou.' }
  }
}

const STATUS_TEXT: Record<CampaignProgress['status'], string> = {
  draft: 'Ciornă',
  sending: 'Se trimite',
  paused: 'Oprită',
  sent: 'Trimisă',
  missing: '—',
}

/** Pluralul românesc: 1 client, 2–19 clienți, 20 de clienți, 101 clienți, 120 de clienți. */
const plural = (n: number, one: string, many: string) => {
  const rest = n % 100
  return `${n} ${n === 1 ? one : n === 0 || (rest >= 1 && rest <= 19) ? many : `de ${many}`}`
}

export function CampaignPanel() {
  const { id } = useDocumentInfo()
  const modified = useFormModified()
  const [progress, setProgress] = useState<CampaignProgress | null>(null)
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'err' | 'warn' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<number | null>(null)
  const lastKick = useRef(0)

  const refresh = useCallback(async () => {
    if (!id) return null
    const state = await call(id, 'stare', 'GET')
    if (state.status) setProgress(state as CampaignProgress)
    return state
  }, [id])

  useEffect(() => {
    if (!id) return
    let alive = true
    void call(id, 'stare', 'GET').then((state) => {
      if (alive && state.status) setProgress(state as CampaignProgress)
    })
    return () => {
      alive = false
    }
  }, [id])

  // Cât timp se trimite: cifrele la câteva secunde; o trimitere rămasă fără trimițător se reia singură.
  useEffect(() => {
    if (!id || progress?.status !== 'sending') return
    const timer = setInterval(async () => {
      const state = await refresh()
      if (state?.status === 'sent' || state?.status === 'paused') window.location.reload()
      if (state?.stalled && Date.now() - lastKick.current > 15_000) {
        lastKick.current = Date.now()
        await call(id, 'continua')
      }
    }, 2500)
    return () => clearInterval(timer)
  }, [id, progress?.status, refresh])

  if (!id) {
    return (
      <div className="pl-adm__card" style={{ marginBottom: 16 }}>
        <span className="pl-adm__muted">Salvează campania ca s-o poți proba și trimite.</span>
      </div>
    )
  }
  if (!progress) return null

  const run = async (action: string, after?: (reply: Reply) => void) => {
    setBusy(true)
    setMessage(null)
    const reply = await call(id, action)
    setBusy(false)
    if (reply.ok === false) setMessage({ text: reply.error ?? 'Nu a mers.', tone: 'err' })
    else after?.(reply)
  }

  const count = async () => {
    setBusy(true)
    setMessage(null)
    const reply = await call(id, 'destinatari', 'GET')
    setBusy(false)
    if (typeof reply.count !== 'number') setMessage({ text: reply.error ?? 'Nu am putut număra destinatarii.', tone: 'err' })
    return reply.count ?? null
  }

  const { status } = progress
  const done = progress.sent + progress.failed + progress.skipped
  const percent = progress.total ? Math.round((done / progress.total) * 100) : 0
  const sendsUrl = `/admin/collections/newsletter-sends?where[campaign][equals]=${id}`

  return (
    <div className="pl-adm__card" style={{ marginBottom: 16, display: 'grid', gap: 12 }}>
      <div className="pl-adm__head">
        <strong>
          Campania: {STATUS_TEXT[status]}
          {progress.dryRun ? ' (simulare, fără Resend)' : ''}
        </strong>
        {status !== 'draft' && progress.total > 0 ? <a href={sendsUrl}>Vezi cui a plecat</a> : null}
      </div>

      {status !== 'draft' ? (
        <>
          <div className="pl-adm__stats">
            <div className="pl-adm__stat">
              <strong>{progress.sent}</strong> trimise din {progress.total}
            </div>
            {progress.pending + progress.sending > 0 ? (
              <div className="pl-adm__stat">
                <strong>{progress.pending + progress.sending}</strong> rămase
              </div>
            ) : null}
            {progress.failed ? (
              <div className="pl-adm__stat">
                <strong>{progress.failed}</strong> eșuate
              </div>
            ) : null}
            {progress.skipped ? (
              <div className="pl-adm__stat">
                <strong>{progress.skipped}</strong> sărite
              </div>
            ) : null}
          </div>
          {status === 'sending' ? (
            <progress className="pl-adm__progress" value={done} max={progress.total || 1} aria-label={`Trimise ${percent}%`} />
          ) : null}
        </>
      ) : null}

      {progress.lastError ? <p className="pl-adm__result pl-adm__result--warn">{progress.lastError}</p> : null}

      {modified ? (
        <span className="pl-adm__muted">Ai modificări nesalvate. Salvează întâi: proba și trimiterea folosesc campania salvată.</span>
      ) : status === 'draft' ? (
        confirm === null ? (
          <span className="pl-adm__actions">
            <Button
              buttonStyle="secondary"
              size="small"
              margin={false}
              disabled={busy}
              onClick={async () => {
                const n = await count()
                if (n !== null) setMessage({ text: `${plural(n, 'client abonat la noutăți', 'clienți abonați la noutăți')}, după destinatarii salvați.`, tone: 'ok' })
              }}
            >
              Câți destinatari?
            </Button>
            <Button
              buttonStyle="secondary"
              size="small"
              margin={false}
              disabled={busy}
              onClick={() =>
                run('proba', (reply) =>
                  setMessage({ text: reply.dryRun ? `Proba simulată (fără RESEND_API_KEY): nimic trimis.` : `Proba a plecat la ${reply.to}. Verifică și pe telefon.`, tone: 'ok' }),
                )
              }
            >
              Trimite-mi o probă
            </Button>
            <Button
              buttonStyle="primary"
              size="small"
              margin={false}
              disabled={busy}
              onClick={async () => {
                const n = await count()
                if (n === 0) setMessage({ text: 'Niciun client abonat la noutăți, după destinatarii salvați.', tone: 'warn' })
                else if (n !== null) setConfirm(n)
              }}
            >
              Trimite campania…
            </Button>
          </span>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            <span className="pl-adm__notice">
              Trimiți campania la {plural(confirm, 'client', 'clienți')}. După pornire, textul și destinatarii nu se mai pot schimba. Ai trimis o probă și ai
              verificat-o?
            </span>
            <span className="pl-adm__actions">
              <Button
                buttonStyle="primary"
                size="small"
                margin={false}
                disabled={busy}
                onClick={() =>
                  run('trimite', () => {
                    setConfirm(null)
                    window.location.reload()
                  })
                }
              >
                {busy ? 'Se pornește…' : `Da, trimite la ${plural(confirm, 'client', 'clienți')}`}
              </Button>
              <Button buttonStyle="subtle" size="small" margin={false} disabled={busy} onClick={() => setConfirm(null)}>
                Renunță
              </Button>
            </span>
          </div>
        )
      ) : status === 'sending' ? (
        <span className="pl-adm__actions">
          <span className="pl-adm__muted">
            {progress.working ? 'Se trimite în fundal; poți închide pagina.' : 'Se reia…'} Oprirea are efect la lotul următor.
          </span>
          <Button buttonStyle="secondary" size="small" margin={false} disabled={busy} onClick={() => run('opreste', () => window.location.reload())}>
            Oprește
          </Button>
        </span>
      ) : status === 'paused' ? (
        <span className="pl-adm__actions">
          <span className="pl-adm__muted">Trimiterea e oprită; cei rămași nu primesc nimic până o reiei.</span>
          <Button buttonStyle="primary" size="small" margin={false} disabled={busy} onClick={() => run('reia', () => window.location.reload())}>
            Reia trimiterea
          </Button>
        </span>
      ) : null}

      {message ? <p className={`pl-adm__result pl-adm__result--${message.tone}`}>{message.text}</p> : null}
    </div>
  )
}
