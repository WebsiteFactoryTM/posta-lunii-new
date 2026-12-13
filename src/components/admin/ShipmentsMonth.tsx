'use client'

/**
 * „Expedițiile lunii” (D-06), deasupra listei de expediții: pentru ediția
 * aleasă (implicit cea care pleacă la sfârșitul lunii curente), câte plicuri
 * merg cu Poșta Română și câte cu Sameday, emiterea AWB-urilor Sameday în lot
 * (un AWB după altul, cu rezultatul pe fiecare rând), etichetele într-un singur
 * PDF și exportul CSV cu adresele pentru Poșta Română.
 */
import { Button } from '@payloadcms/ui'
import { useCallback, useEffect, useRef, useState } from 'react'

import { addMonths, editionLabel } from '@/lib/editions'

import { AwbButtons, awbRequest, DELIVERY_LABEL, isBlocked, outcomeText, outcomeTone, STATUS_LABEL, type AwbAction, type AwbOutcome, type ShipmentLite } from './awb-actions'

type Summary = {
  edition: string
  dryRun: boolean
  counts: {
    postaRomana: number
    postaRomanaPending: number
    international: number
    samedayPending: number
    samedayIssued: number
    samedayReal: number
    samedaySimulated: number
    samedayBlocked: number
    canceled: number
  }
  overdue: number
  overduePostaRomana: number
  labelsPerFile: number
  truncated: boolean
  sameday: Array<ShipmentLite & { order: number; key: string; reference: string }>
}

type RowResult = { text: string; tone: string }

async function fetchSummary(edition: string | null): Promise<Summary> {
  const response = await fetch(`/api/shipments/editie${edition ? `?editie=${edition}` : ''}`, { credentials: 'include' })
  if (!response.ok) throw new Error(String(response.status))
  return (await response.json()) as Summary
}

async function postAction(path: string): Promise<{ ok?: boolean; updated?: number; reset?: number; error?: string }> {
  try {
    const response = await fetch(path, { method: 'POST', credentials: 'include' })
    return ((await response.json().catch(() => null)) as { error?: string } | null) ?? { error: `Eroare ${response.status}` }
  } catch {
    return { error: 'Fără conexiune la server.' }
  }
}

export function ShipmentsMonth() {
  const [edition, setEdition] = useState<string | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<Record<number, RowResult>>({})
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  const [notice, setNotice] = useState<RowResult | null>(null)
  const [confirm, setConfirm] = useState<'posta-romana' | 'simulate' | null>(null)
  const stop = useRef(false)
  // Doar ultimul răspuns contează: o ediție aleasă rapid nu e suprascrisă de una mai veche.
  const latest = useRef(0)

  const load = useCallback((wanted: string | null) => {
    const request = ++latest.current
    return fetchSummary(wanted)
      .then((next) => {
        if (request !== latest.current) return
        setSummary(next)
        setEdition(next.edition)
        setError(null)
      })
      .catch(() => {
        // Sumarul anterior rămâne pe ecran; eroarea apare deasupra, cu „Reîncearcă”.
        if (request === latest.current) setError('Expedițiile nu au putut fi încărcate.')
      })
  }, [])

  useEffect(() => {
    void load(null)
  }, [load])

  const go = (months: number) => {
    if (!edition || batch) return
    setResults({})
    setNotice(null)
    void load(addMonths(edition, months))
  }

  const pick = (value: string) => {
    if (batch || !/^\d{4}-\d{2}$/.test(value)) return
    setResults({})
    setNotice(null)
    void load(value)
  }

  const record = (id: number) => (outcome: AwbOutcome, action: AwbAction) => {
    setResults((prev) => ({ ...prev, [id]: { text: outcomeText(outcome, action), tone: outcomeTone(outcome) } }))
    void load(edition)
  }

  const issueAll = async () => {
    if (!summary) return
    // Plicurile blocate (rezultat nesigur) nu intră în lot: întâi se verifică în eAWB.
    const pending = summary.sameday.filter((s) => s.status === 'pending' && !s.awb && !isBlocked(s))
    stop.current = false
    setBatch({ done: 0, total: pending.length })
    for (const [index, s] of pending.entries()) {
      if (stop.current) break
      const outcome = await awbRequest(s.id, 'awb')
      setResults((prev) => ({ ...prev, [s.id]: { text: outcomeText(outcome, 'awb'), tone: outcomeTone(outcome) } }))
      setBatch({ done: index + 1, total: pending.length })
      // Sameday nu răspunde: restul lotului ar da la fel; ne oprim ca să se verifice.
      if (!outcome.ok && outcome.uncertain) break
    }
    setBatch(null)
    await load(edition)
  }

  const bulk = async (kind: 'posta-romana' | 'simulate') => {
    if (!edition) return
    setConfirm(null)
    const path = kind === 'posta-romana' ? `/api/shipments/posta-romana-expediat?editie=${edition}` : `/api/shipments/simulate-reset?editie=${edition}`
    const result = await postAction(path)
    setNotice(
      result.error
        ? { text: result.error, tone: 'err' }
        : kind === 'posta-romana'
          ? { text: `${result.updated ?? 0} plicuri Poșta Română marcate „Expediat”.`, tone: 'ok' }
          : { text: `${result.reset ?? 0} AWB-uri simulate șterse; plicurile sunt din nou „De expediat”.`, tone: 'ok' },
    )
    await load(edition)
  }

  if (!summary || !edition) {
    return error ? (
      <div className="pl-adm__notice" style={{ marginBottom: 16 }}>
        {error}{' '}
        <Button buttonStyle="subtle" size="small" margin={false} onClick={() => void load(null)}>
          Reîncearcă
        </Button>
      </div>
    ) : (
      <p className="pl-adm__muted">Se încarcă expedițiile lunii…</p>
    )
  }

  const { counts } = summary
  const labelFiles = Math.ceil(counts.samedayReal / summary.labelsPerFile)
  const failed = Object.values(results).filter((r) => r.tone === 'err' || r.tone === 'warn').length

  return (
    <div className="pl-adm" style={{ marginTop: 8 }}>
      <section className="pl-adm__card">
        <div className="pl-adm__head" style={{ marginBottom: 12 }}>
          <Button buttonStyle="subtle" size="small" margin={false} onClick={() => go(-1)} disabled={Boolean(batch)} aria-label="Ediția anterioară">
            ←
          </Button>
          <h3>Expedițiile ediției {editionLabel(edition)}</h3>
          <Button buttonStyle="subtle" size="small" margin={false} onClick={() => go(1)} disabled={Boolean(batch)} aria-label="Ediția următoare">
            →
          </Button>
          <input
            type="month"
            className="pl-adm__month"
            aria-label="Alege ediția"
            value={edition}
            disabled={Boolean(batch)}
            onChange={(event) => pick(event.target.value)}
          />
          {summary.dryRun && <span className="pl-adm__badge pl-adm__badge--warn">Sameday în simulare (SAMEDAY_DRY_RUN)</span>}
        </div>

        {error && (
          <p className="pl-adm__notice">
            {error}{' '}
            <Button buttonStyle="subtle" size="small" margin={false} onClick={() => void load(edition)}>
              Reîncearcă
            </Button>
          </p>
        )}
        {summary.truncated && <p className="pl-adm__notice">Ediția are foarte multe plicuri: cifrele și lista de mai jos sunt parțiale.</p>}

        <div className="pl-adm__stats">
          <div className="pl-adm__stat">
            <strong>{counts.postaRomana}</strong>Poșta Română
          </div>
          <div className="pl-adm__stat">
            <strong>{counts.international}</strong>Internațional
          </div>
          <div className="pl-adm__stat">
            <strong>{counts.samedayPending}</strong>Sameday fără AWB
          </div>
          <div className="pl-adm__stat">
            <strong>{counts.samedayIssued}</strong>Sameday cu AWB
            {counts.samedaySimulated > 0 && <div className="pl-adm__muted">{counts.samedaySimulated} simulate</div>}
          </div>
        </div>

        {counts.samedayBlocked > 0 && (
          <p className="pl-adm__notice" style={{ marginTop: 12 }}>
            {counts.samedayBlocked} {counts.samedayBlocked === 1 ? 'plic are' : 'plicuri au'} emiterea cu rezultat nesigur. Verifică în eAWB Sameday (după numărul comenzii), apoi alege pe rând „Nu există” sau „Există”.
          </p>
        )}
        {summary.overdue > 0 && (
          <p className="pl-adm__notice" style={{ marginTop: 12 }}>
            {summary.overdue} {summary.overdue === 1 ? 'plic Sameday din edițiile anterioare e' : 'plicuri Sameday din edițiile anterioare sunt'} încă „De expediat”. Filtrează lista de mai jos după stare.
          </p>
        )}
        {summary.overduePostaRomana > 0 && (
          <p className="pl-adm__muted" style={{ marginTop: 8 }}>
            {summary.overduePostaRomana} plicuri Poșta Română din edițiile anterioare nu sunt marcate „Expediat”.
          </p>
        )}

        <div className="pl-adm__actions" style={{ marginTop: 14 }}>
          {batch ? (
            <>
              <span>
                Se emit AWB-urile: {batch.done} din {batch.total}…
              </span>
              <Button buttonStyle="secondary" size="small" margin={false} onClick={() => (stop.current = true)}>
                Oprește după cel curent
              </Button>
            </>
          ) : (
            // Plicurile blocate nu intră în lot (vezi `issueAll`): nu le numărăm nici pe buton.
            <Button buttonStyle="primary" size="small" margin={false} disabled={!(counts.samedayPending - counts.samedayBlocked)} onClick={issueAll}>
              Emite AWB-urile Sameday ({counts.samedayPending - counts.samedayBlocked})
            </Button>
          )}
          {labelFiles <= 1 ? (
            <Button buttonStyle="secondary" size="small" margin={false} el="anchor" url={`/api/shipments/etichete?editie=${edition}`} newTab disabled={!counts.samedayReal}>
              Descarcă etichetele ({counts.samedayReal})
            </Button>
          ) : (
            // Un PDF cu toate ar depăși limita unui răspuns: câte un fișier la fiecare `labelsPerFile` etichete.
            Array.from({ length: labelFiles }, (_, i) => {
              const from = i * summary.labelsPerFile + 1
              const to = Math.min((i + 1) * summary.labelsPerFile, counts.samedayReal)
              return (
                <Button key={i} buttonStyle="secondary" size="small" margin={false} el="anchor" url={`/api/shipments/etichete?editie=${edition}&pagina=${i + 1}`} newTab>
                  Etichete {from}–{to}
                </Button>
              )
            })
          )}
          <Button
            buttonStyle="secondary"
            size="small"
            margin={false}
            el="anchor"
            url={`/api/shipments/posta-romana.csv?editie=${edition}`}
            disabled={!(counts.postaRomana + counts.international)}
          >
            Export CSV Poșta Română ({counts.postaRomana + counts.international})
          </Button>
          {counts.postaRomanaPending > 0 &&
            (confirm === 'posta-romana' ? (
              <>
                <Button buttonStyle="primary" size="small" margin={false} onClick={() => void bulk('posta-romana')}>
                  Da, au fost predate la poștă
                </Button>
                <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setConfirm(null)}>
                  Renunță
                </Button>
              </>
            ) : (
              <Button buttonStyle="secondary" size="small" margin={false} disabled={Boolean(batch)} onClick={() => setConfirm('posta-romana')}>
                Marchează Poșta Română „Expediat” ({counts.postaRomanaPending})
              </Button>
            ))}
          {counts.samedaySimulated > 0 &&
            (confirm === 'simulate' ? (
              <>
                <Button buttonStyle="secondary" className="pl-adm__danger" size="small" margin={false} onClick={() => void bulk('simulate')}>
                  Da, șterge AWB-urile simulate
                </Button>
                <Button buttonStyle="subtle" size="small" margin={false} onClick={() => setConfirm(null)}>
                  Renunță
                </Button>
              </>
            ) : (
              <Button buttonStyle="subtle" size="small" margin={false} disabled={Boolean(batch)} onClick={() => setConfirm('simulate')}>
                Șterge AWB-urile simulate ({counts.samedaySimulated})
              </Button>
            ))}
          {failed > 0 && !batch && <span className="pl-adm__result pl-adm__result--err">{failed} cu eroare sau de verificat: vezi rândurile de mai jos.</span>}
        </div>
        {notice && <p className={`pl-adm__result pl-adm__result--${notice.tone}`}>{notice.text}</p>}
      </section>

      {summary.sameday.length > 0 && (
        <section className="pl-adm__card">
          <h4>Sameday · {editionLabel(edition)}</h4>
          <div className="pl-adm__table-wrap">
            <table className="pl-adm__table">
              <thead>
                <tr>
                  <th>Comanda</th>
                  <th>Destinatar</th>
                  <th>Livrare</th>
                  <th>Stare</th>
                  <th>AWB / rezultat</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {summary.sameday.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <a href={`/admin/collections/orders/${s.order}`}>{s.reference}</a>
                      {s.sequence > 1 && <div className="pl-adm__muted">plicul {s.sequence}</div>}
                    </td>
                    <td>
                      {s.recipientName ?? '—'}
                      <div className="pl-adm__muted">{s.deliveryType === 'easybox' ? s.lockerName : s.city}</div>
                    </td>
                    <td>{DELIVERY_LABEL(s)}</td>
                    <td>
                      <span className={`pl-adm__badge${s.status === 'pending' ? '' : ' pl-adm__badge--ok'}`}>{STATUS_LABEL[s.status]}</span>
                    </td>
                    <td>
                      {s.awb ? `${s.awb}${s.dryRun ? ' (simulat)' : ''}` : '—'}
                      {results[s.id] ? (
                        <div className={`pl-adm__result pl-adm__result--${results[s.id].tone}`}>{results[s.id].text}</div>
                      ) : (
                        s.awbError && !s.awb && <div className={`pl-adm__result pl-adm__result--${isBlocked(s) ? 'warn' : 'err'}`}>{s.awbError}</div>
                      )}
                    </td>
                    <td>{!batch && <AwbButtons shipment={s} onDone={record(s.id)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
