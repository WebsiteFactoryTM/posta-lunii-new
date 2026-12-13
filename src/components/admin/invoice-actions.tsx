'use client'

/**
 * Factura unei plăți în Fișa comenzii (F3-3): starea, „Emite factura”, PDF-ul.
 * Emiterea merge prin `POST /api/payments/:id/factura` (aceeași logică, cu
 * aceleași protecții ca emiterea automată de la plată).
 */
import { Button } from '@payloadcms/ui'
import { useState } from 'react'

import type { Payment } from '@/payload-types'

type InvoiceOutcome =
  | { status: 'issued'; series: string; number: string; dryRun: boolean; emailed: boolean }
  | { status: 'skipped' | 'not-started'; reason: string }
  | { status: 'failed' | 'needs-check' | 'error'; error: string }

export function invoiceOutcomeText(outcome: InvoiceOutcome): { text: string; ok: boolean } {
  switch (outcome.status) {
    case 'issued':
      return {
        ok: true,
        text: outcome.dryRun
          ? `Factură simulată ${outcome.series} ${outcome.number} (SMARTBILL_DRY_RUN=1): nimic emis în SmartBill.`
          : `Factura ${outcome.series} ${outcome.number} a fost emisă${outcome.emailed ? ' și trimisă clientului' : '; emailul către client nu a plecat (se reia noaptea)'}.`,
      }
    case 'skipped':
    case 'not-started':
      return { ok: false, text: outcome.reason }
    default:
      return { ok: false, text: outcome.error }
  }
}

/** Ce scrie în coloana „Factura”. */
export function invoiceCell(p: Payment): { text: string; tone: 'ok' | 'warn' | 'err' | '' } {
  const number = p.invoice?.number ? `${p.invoice.series ?? ''} ${p.invoice.number}`.trim() : ''
  switch (p.invoiceStatus) {
    case 'issued':
      return { text: p.invoice?.dryRun ? `${number} (simulată)` : number, tone: p.invoice?.dryRun ? 'warn' : 'ok' }
    case 'issuing':
      return { text: `se emite… (începută ${p.updatedAt ? new Date(p.updatedAt).toLocaleTimeString('ro-RO', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' }) : ''})`, tone: 'warn' }
    case 'failed':
      return { text: `eroare: ${p.invoice?.error ?? 'necunoscută'}`, tone: 'err' }
    case 'needs-check':
      return { text: `de verificat în SmartBill: ${p.invoice?.error ?? ''}`, tone: 'err' }
    case 'skipped':
      return { text: `fără factură: ${p.invoice?.error ?? (p.amount > 0 ? 'marcată de mână' : '0 lei')}`, tone: '' }
    default:
      return { text: '—', tone: '' }
  }
}

async function issueRequest(paymentId: number, force: boolean): Promise<InvoiceOutcome> {
  try {
    const response = await fetch(`/api/payments/${paymentId}/factura`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force }),
    })
    const body = (await response.json().catch(() => null)) as Partial<InvoiceOutcome> & { error?: string } | null
    if (!body?.status) return { status: 'error', error: body?.error ?? `Serverul a răspuns ${response.status}.` }
    return body as InvoiceOutcome
  } catch {
    return { status: 'error', error: 'Serverul nu a răspuns. Reîncarcă fișa înainte să încerci din nou.' }
  }
}

async function recordRequest(paymentId: number, series: string, number: string): Promise<InvoiceOutcome> {
  try {
    const response = await fetch(`/api/payments/${paymentId}/factura-existenta`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ series, number }),
    })
    const body = (await response.json().catch(() => null)) as (Partial<InvoiceOutcome> & { error?: string }) | null
    if (!body?.status) return { status: 'error', error: body?.error ?? `Serverul a răspuns ${response.status}.` }
    return body as InvoiceOutcome
  } catch {
    return { status: 'error', error: 'Serverul nu a răspuns. Reîncarcă fișa înainte să încerci din nou.' }
  }
}

/** „Factura există în SmartBill”: seria și numărul, fără o nouă emitere. */
function ExistingInvoiceForm({ payment, onDone, onCancel }: { payment: Payment; onDone: (outcome: InvoiceOutcome) => void; onCancel: () => void }) {
  const [series, setSeries] = useState(payment.invoice?.series && !payment.invoice?.dryRun ? payment.invoice.series : 'AS')
  const [number, setNumber] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <span className="pl-adm__actions">
      <input className="pl-adm__mini" aria-label="Seria" value={series} onChange={(e) => setSeries(e.target.value.toUpperCase())} size={4} />
      <input className="pl-adm__mini" aria-label="Numărul" placeholder="0074" inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} size={6} />
      <Button
        buttonStyle="primary"
        size="small"
        margin={false}
        disabled={busy || !number}
        onClick={async () => {
          setBusy(true)
          const outcome = await recordRequest(payment.id, series, number)
          setBusy(false)
          onDone(outcome)
        }}
      >
        {busy ? 'Se verifică…' : 'Salvează'}
      </Button>
      <Button buttonStyle="subtle" size="small" margin={false} onClick={onCancel}>
        Renunță
      </Button>
    </span>
  )
}

export function InvoiceButtons({ payment, onDone }: { payment: Payment; onDone: (outcome: InvoiceOutcome) => void }) {
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'idle' | 'confirm' | 'existing'>('idle')

  const run = async (force: boolean) => {
    setBusy(true)
    setMode('idle')
    const outcome = await issueRequest(payment.id, force)
    setBusy(false)
    onDone(outcome)
  }

  if (payment.invoiceStatus === 'issued' && !payment.invoice?.dryRun) {
    return (
      <Button buttonStyle="secondary" size="small" margin={false} el="anchor" url={`/api/payments/${payment.id}/factura.pdf`} newTab>
        PDF
      </Button>
    )
  }
  if (payment.invoiceStatus === 'issuing' || !(payment.amount > 0)) return null
  if (mode === 'existing') return <ExistingInvoiceForm payment={payment} onDone={(o) => (setMode('idle'), onDone(o))} onCancel={() => setMode('idle')} />

  const existing = (
    <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setMode('existing')}>
      Factura există…
    </Button>
  )

  // „De verificat” sau „fără factură”: poate există deja în SmartBill, sau nu trebuie emisă.
  // Emiterea cere o confirmare explicită.
  if (payment.invoiceStatus === 'needs-check' || payment.invoiceStatus === 'skipped') {
    return mode === 'confirm' ? (
      <span className="pl-adm__actions">
        <Button buttonStyle="secondary" className="pl-adm__danger" size="small" margin={false} disabled={busy} onClick={() => run(true)}>
          {busy ? 'Se emite…' : payment.invoiceStatus === 'needs-check' ? 'Am verificat, nu există: emite' : 'Da, emite factura'}
        </Button>
        <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setMode('idle')}>
          Renunță
        </Button>
      </span>
    ) : (
      <span className="pl-adm__actions">
        <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setMode('confirm')}>
          Emite totuși…
        </Button>
        {existing}
      </span>
    )
  }

  return (
    <span className="pl-adm__actions">
      <Button buttonStyle="primary" size="small" margin={false} disabled={busy} onClick={() => run(false)}>
        {busy ? 'Se emite…' : payment.invoice?.dryRun ? 'Emite factura reală' : 'Emite factura'}
      </Button>
      {payment.invoiceStatus === 'failed' && existing}
    </span>
  )
}
