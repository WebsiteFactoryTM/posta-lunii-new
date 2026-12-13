'use client'

/**
 * Acțiunile AWB din admin, comune Fișei comenzii, panoului de pe expediție și
 * „Expedițiilor lunii”. Vorbesc doar cu rutele `/api/shipments/...` (lib/shipments-admin.ts).
 */
import { Button } from '@payloadcms/ui'
import { useState } from 'react'

import './admin.css'

export type ShipmentLite = {
  id: number
  sequence: number
  edition: string
  carrier: 'posta-romana' | 'sameday'
  deliveryType: 'home' | 'easybox' | 'international'
  status: 'pending' | 'awb-issued' | 'sent' | 'delivered' | 'canceled'
  awb?: string | null
  awbIssuedAt?: string | null
  dryRun?: boolean | null
  awbError?: string | null
  /** Din sumarul ediției; altfel se deduce din `awbIssuedAt`. */
  blocked?: boolean
  recipientName?: string | null
  city?: string | null
  lockerName?: string | null
}

export type AwbOutcome =
  | { ok: true; shipmentId: number; awb: string; dryRun: boolean; cost: number }
  | { ok: false; shipmentId: number; error: string; suggestions?: string[]; uncertain?: boolean }

export type AwbAction = 'awb' | 'awb-anulare' | 'awb-deblocare' | 'awb-existent'

/** Emitere cu rezultat nesigur (sau în curs): fără AWB, dar cu ora încercării. */
export const isBlocked = (s: Pick<ShipmentLite, 'awb' | 'awbIssuedAt' | 'blocked'>) => s.blocked ?? (!s.awb && Boolean(s.awbIssuedAt))

/** Culoarea rezultatului: verde, roșu, galben (de verificat) sau neutru (deja făcut în alt tab). */
export const outcomeTone = (outcome: AwbOutcome): 'ok' | 'err' | 'warn' | 'neutral' =>
  outcome.ok ? 'ok' : outcome.uncertain ? 'warn' : /^are deja AWB/.test(outcome.error) ? 'neutral' : 'err'

export const STATUS_LABEL: Record<ShipmentLite['status'], string> = {
  pending: 'De expediat',
  'awb-issued': 'AWB emis',
  sent: 'Expediat',
  delivered: 'Livrat',
  canceled: 'Anulat',
}

export const DELIVERY_LABEL = (s: Pick<ShipmentLite, 'carrier' | 'deliveryType'>) =>
  s.carrier === 'sameday' ? (s.deliveryType === 'easybox' ? 'Sameday · easybox' : 'Sameday · adresă') : s.deliveryType === 'international' ? 'Poșta Română · internațional' : 'Poșta Română'

export const labelUrl = (id: number) => `/api/shipments/${id}/eticheta`

export async function awbRequest(id: number, action: AwbAction, data?: Record<string, unknown>): Promise<AwbOutcome> {
  try {
    const response = await fetch(`/api/shipments/${id}/${action}`, {
      method: 'POST',
      credentials: 'include',
      ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}),
    })
    const body = (await response.json().catch(() => null)) as AwbOutcome | { error?: string } | null
    if (body && 'ok' in body) return body
    return { ok: false, shipmentId: id, error: body?.error ?? `Eroare ${response.status}` }
  } catch {
    return { ok: false, shipmentId: id, error: 'Fără conexiune la server.' }
  }
}

export const outcomeText = (outcome: AwbOutcome, action: AwbAction) => {
  if (!outcome.ok) return `${outcome.error}${outcome.suggestions?.length ? ` — poate: ${outcome.suggestions.join(', ')}` : ''}`
  if (action === 'awb-anulare') return `AWB ${outcome.awb} anulat`
  if (action === 'awb-deblocare') return 'Plic deblocat: poți emite AWB-ul din nou.'
  if (action === 'awb-existent') return `AWB ${outcome.awb} trecut pe plic`
  return `AWB ${outcome.awb}${outcome.dryRun ? ' (simulat)' : ''}${outcome.cost ? ` · ${outcome.cost.toFixed(2)} lei` : ''}`
}

/**
 * Plic blocat de o emitere cu rezultat nesigur: întâi se verifică în eAWB
 * Sameday (după numărul comenzii), apoi „Nu există” (deblochează) sau
 * „Există” (cu numărul AWB-ului găsit).
 */
function BlockedButtons({ shipment, onDone }: { shipment: ShipmentLite; onDone: (outcome: AwbOutcome, action: AwbAction) => void }) {
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'idle' | 'confirm-reset' | 'enter-awb'>('idle')
  const [awb, setAwb] = useState('')

  const run = async (action: AwbAction, body?: Record<string, unknown>) => {
    setBusy(true)
    const outcome = await awbRequest(shipment.id, action, body)
    setBusy(false)
    setMode('idle')
    onDone(outcome, action)
  }

  if (mode === 'enter-awb') {
    return (
      <form
        className="pl-adm__actions"
        onSubmit={(event) => {
          event.preventDefault()
          if (awb.trim()) void run('awb-existent', { awb: awb.trim() })
        }}
      >
        <input className="pl-adm__mini" aria-label="Numărul AWB găsit în eAWB" placeholder="AWB din eAWB" value={awb} onChange={(e) => setAwb(e.target.value)} autoFocus />
        <Button buttonStyle="primary" size="small" margin={false} type="submit" disabled={busy || !awb.trim()}>
          {busy ? 'Se verifică…' : 'Salvează AWB'}
        </Button>
        <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setMode('idle')}>
          Renunță
        </Button>
      </form>
    )
  }

  return (
    <span className="pl-adm__actions">
      {mode === 'confirm-reset' ? (
        <Button buttonStyle="secondary" className="pl-adm__danger" size="small" margin={false} disabled={busy} onClick={() => run('awb-deblocare')}>
          {busy ? 'Se deblochează…' : 'Da, am verificat: nu există'}
        </Button>
      ) : (
        <Button buttonStyle="secondary" size="small" margin={false} onClick={() => setMode('confirm-reset')}>
          Nu există la Sameday
        </Button>
      )}
      <Button buttonStyle="secondary" size="small" margin={false} onClick={() => setMode('enter-awb')}>
        Există…
      </Button>
      {mode === 'confirm-reset' && (
        <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setMode('idle')}>
          Renunță
        </Button>
      )}
    </span>
  )
}

/**
 * Butoanele unui plic: „Emite AWB” (Sameday, de expediat), apoi „Etichetă” și
 * „Anulează AWB” (cu un al doilea click de confirmare: anularea la curier e definitivă).
 */
export function AwbButtons({ shipment, onDone }: { shipment: ShipmentLite; onDone: (outcome: AwbOutcome, action: AwbAction) => void }) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  if (shipment.carrier !== 'sameday') return null
  if (shipment.status === 'pending' && isBlocked(shipment)) return <BlockedButtons shipment={shipment} onDone={onDone} />

  const run = async (action: AwbAction) => {
    setBusy(true)
    setConfirming(false)
    const outcome = await awbRequest(shipment.id, action)
    setBusy(false)
    onDone(outcome, action)
  }

  if (shipment.status === 'pending' && !shipment.awb) {
    return (
      <Button buttonStyle="primary" size="small" margin={false} disabled={busy} onClick={() => run('awb')}>
        {busy ? 'Se emite…' : 'Emite AWB'}
      </Button>
    )
  }

  if (shipment.status === 'awb-issued' && shipment.awb) {
    return (
      <span className="pl-adm__actions">
        {!shipment.dryRun && (
          <Button buttonStyle="secondary" size="small" margin={false} el="anchor" url={labelUrl(shipment.id)} newTab>
            Etichetă
          </Button>
        )}
        {confirming ? (
          <>
            <Button buttonStyle="secondary" className="pl-adm__danger" size="small" margin={false} disabled={busy} onClick={() => run('awb-anulare')}>
              {busy ? 'Se anulează…' : 'Da, anulează la Sameday'}
            </Button>
            <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setConfirming(false)}>
              Renunță
            </Button>
          </>
        ) : (
          <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setConfirming(true)}>
            Anulează AWB
          </Button>
        )}
      </span>
    )
  }

  return null
}
