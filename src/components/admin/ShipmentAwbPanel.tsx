'use client'

/**
 * Panoul AWB de pe pagina unei expediții. După o acțiune pagina se reîncarcă:
 * altfel formularul ar păstra starea veche („De expediat”) și un „Salvează”
 * apăsat apoi ar scrie-o peste AWB-ul abia emis.
 */
import { useDocumentInfo, useFormModified } from '@payloadcms/ui'
import { useEffect, useState } from 'react'

import { AwbButtons, isBlocked, outcomeText, outcomeTone, type AwbAction, type AwbOutcome, type ShipmentLite } from './awb-actions'

export function ShipmentAwbPanel() {
  const { id } = useDocumentInfo()
  const modified = useFormModified()
  const [shipment, setShipment] = useState<ShipmentLite | null>(null)
  const [result, setResult] = useState<{ text: string; tone: string } | null>(null)

  useEffect(() => {
    if (!id) return
    fetch(`/api/shipments/${id}?depth=0`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((doc: ShipmentLite | null) => setShipment(doc))
      .catch(() => setShipment(null))
  }, [id])

  if (!shipment || shipment.carrier !== 'sameday') return null

  const done = (outcome: AwbOutcome, action: AwbAction) => {
    setResult({ text: outcomeText(outcome, action), tone: outcomeTone(outcome) })
    if (outcome.ok || outcome.uncertain) setTimeout(() => window.location.reload(), outcome.ok ? 900 : 2500)
  }
  const blocked = isBlocked(shipment)

  return (
    <div className="pl-adm__card" style={{ marginBottom: 16 }}>
      <div className="pl-adm__head">
        <strong>{shipment.awb ? `AWB ${shipment.awb}${shipment.dryRun ? ' (simulat)' : ''}` : blocked ? 'Emitere cu rezultat nesigur' : 'Fără AWB Sameday'}</strong>
        {modified ? (
          <span className="pl-adm__muted">Ai modificări nesalvate. Salvează întâi (AWB-ul folosește adresa salvată), apoi emite AWB-ul.</span>
        ) : (
          <AwbButtons shipment={shipment} onDone={done} />
        )}
      </div>
      {!result && shipment.awbError && !shipment.awb && (
        <p className={`pl-adm__result pl-adm__result--${blocked ? 'warn' : 'err'}`}>
          {blocked ? shipment.awbError : `Ultima încercare: ${shipment.awbError}`}
        </p>
      )}
      {!result && blocked && !shipment.awbError && (
        <p className="pl-adm__result pl-adm__result--warn">
          Emiterea a pornit la {new Date(shipment.awbIssuedAt!).toLocaleString('ro-RO')} și nu s-a încheiat. Dacă au trecut câteva minute, verifică în eAWB Sameday.
        </p>
      )}
      {result && <p className={`pl-adm__result pl-adm__result--${result.tone}`}>{result.text}</p>}
    </div>
  )
}
