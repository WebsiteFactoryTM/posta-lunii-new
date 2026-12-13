'use client'

import dynamic from 'next/dynamic'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

/**
 * Selectorul de easybox: o fereastră `<dialog>` nativă (capcana de focus și
 * Escape vin din browser), cu căutare, „lângă mine” și două vederi — listă și
 * hartă. Harta (Leaflet) se descarcă doar când e cerută; lista funcționează și
 * fără ea.
 *
 * Fereastra se randează în `body` (portal), nu în formularul comenzii: altfel
 * Enter în câmpul de căutare ar trimite comanda.
 */

export type Easybox = {
  lockerId: number
  name: string
  address: string
  city: string | null
  county: string | null
  postalCode: string | null
  lat: number | null
  lng: number | null
}

const EasyboxMap = dynamic(() => import('./EasyboxMap'), {
  ssr: false,
  loading: () => <p className="pl-ebx__status">Se încarcă harta…</p>,
})

type Props = {
  open: boolean
  selected: Easybox | null
  onClose: () => void
  onSelect: (locker: Easybox) => void
}

export type LockerPage = { results: Easybox[]; truncated: boolean }

async function fetchLockers(params: Record<string, string>, signal?: AbortSignal): Promise<LockerPage> {
  const response = await fetch(`/api/lockers?${new URLSearchParams(params)}`, { signal })
  if (!response.ok) throw new Error(String(response.status))
  const body = (await response.json()) as { results?: Easybox[]; truncated?: boolean }
  return { results: body.results ?? [], truncated: Boolean(body.truncated) }
}

const TEXT_LIMIT = 60

const noSubscribe = () => () => {}

export function EasyboxPicker({ open, selected, onClose, onSelect }: Props) {
  const id = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Easybox[]>([])
  const [truncated, setTruncated] = useState(false)
  const [status, setStatus] = useState<'idle' | 'loading' | 'error' | 'empty' | 'ready'>('idle')
  // Portalul are nevoie de `document`: în browser da, la randarea pe server nu (fereastra e oricum închisă).
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false)
  const [view, setView] = useState<'list' | 'map'>('list')
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      searchRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open, mounted])

  // Căutarea după text, la 250 ms după ultima literă.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setStatus('loading')
      fetchLockers({ q, limit: String(TEXT_LIMIT) }, controller.signal)
        .then((found) => {
          setResults(found.results)
          setTruncated(found.truncated)
          setStatus(found.results.length ? 'ready' : 'empty')
        })
        .catch(() => {
          if (!controller.signal.aborted) setStatus('error')
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  const nearMe = () => {
    if (!navigator.geolocation) {
      setStatus('error')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false)
        setStatus('loading')
        setQuery('')
        fetchLockers({ lat: String(position.coords.latitude), lng: String(position.coords.longitude), limit: '30' })
          .then((found) => {
            // „Cele mai apropiate” e întotdeauna o selecție: nu spunem „primele”.
            setResults(found.results)
            setTruncated(false)
            setStatus(found.results.length ? 'ready' : 'empty')
          })
          .catch(() => setStatus('error'))
      },
      () => {
        setLocating(false)
        setStatus('error')
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 },
    )
  }

  const message =
    status === 'loading'
      ? 'Caut…'
      : status === 'error'
        ? 'Nu am putut încărca easybox-urile. Verifică conexiunea și încearcă din nou.'
        : status === 'empty'
          ? 'Niciun easybox găsit. Încearcă doar numele localității.'
          : status === 'ready'
            ? truncated
              ? `Primele ${results.length} easybox-uri. Adaugă strada sau cartierul ca să restrângi căutarea.`
              : `${results.length === 1 ? 'Un easybox găsit' : `${results.length} easybox-uri găsite`}.`
            : 'Scrie localitatea sau strada, ori folosește „Lângă mine”.'

  if (!mounted) return null

  return createPortal(
    <dialog
      ref={dialogRef}
      className="pl-ebx"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        // Clic pe fundal (în afara conținutului) = închide.
        if (event.target === dialogRef.current) onClose()
      }}
    >
      <div className="pl-ebx__inner">
        <header className="pl-ebx__head">
          <h2 className="pl-co__h" id={`${id}-title`}>
            Alege easybox-ul
          </h2>
          <button type="button" className="pl-ebx__close" onClick={onClose} aria-label="Închide">
            ×
          </button>
        </header>

        <div className="pl-ebx__search">
          <label className="pl-field">
            <span className="pl-sr">Caută easybox</span>
            <input
              ref={searchRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              placeholder="Ex. Cluj-Napoca, Calea Florești"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="button" className="pl-btn pl-btn--ghost pl-btn--sm" onClick={nearMe} disabled={locating}>
            {locating ? 'Te localizez…' : 'Lângă mine'}
          </button>
        </div>

        <div className="pl-ebx__tabs" role="tablist" aria-label="Mod de afișare">
          {(['list', 'map'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={view === tab}
              className={`pl-ebx__tab${view === tab ? ' is-active' : ''}`}
              onClick={() => setView(tab)}
            >
              {tab === 'list' ? 'Listă' : 'Hartă'}
            </button>
          ))}
        </div>

        <p className="pl-ebx__status" role="status">
          {message}
        </p>

        {view === 'list' ? (
          <ul className="pl-ebx__list">
            {results.map((locker) => (
              <li key={locker.lockerId}>
                <button
                  type="button"
                  className={`pl-ebx__item${selected?.lockerId === locker.lockerId ? ' is-selected' : ''}`}
                  onClick={() => onSelect(locker)}
                >
                  <b>{locker.name}</b>
                  <span>
                    {locker.address}, {locker.city}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EasyboxMap points={results} selected={selected} onSelect={onSelect} fetchLockers={fetchLockers} />
        )}
      </div>
    </dialog>,
    document.body,
  )
}
