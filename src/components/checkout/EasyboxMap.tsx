'use client'

import 'leaflet/dist/leaflet.css'

import L from 'leaflet'
import { useEffect, useRef, useState } from 'react'

import type { Easybox, LockerPage } from './EasyboxPicker'

/**
 * Harta easybox-urilor (încărcată doar la cerere, din `EasyboxPicker`).
 * Prima vedere se încadrează pe rezultatele căutării; apoi, la fiecare oprire a
 * hărții, se cer punctele din cadrul vizibil — de la zoom de oraș în sus, ca să
 * nu desenăm mii de pinuri. Pinurile sunt `divIcon` (fără PNG-urile Leaflet,
 * care nu se găsesc sub Next). Model: `PickupPointMap.tsx` din PetZaniverse,
 * fără grupare pe server.
 */

type Props = {
  points: Easybox[]
  selected: Easybox | null
  onSelect: (locker: Easybox) => void
  fetchLockers: (params: Record<string, string>, signal?: AbortSignal) => Promise<LockerPage>
}

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
const ROMANIA: L.LatLngBoundsExpression = [
  [43.6, 20.2],
  [48.3, 29.7],
]
const MIN_FETCH_ZOOM = 12

type Located = Easybox & { lat: number; lng: number }
const located = (p: Easybox): p is Located => typeof p.lat === 'number' && typeof p.lng === 'number'

const pin = (active: boolean) =>
  L.divIcon({
    className: '',
    html: `<span class="pl-pin${active ? ' pl-pin--active' : ''}" aria-hidden="true"></span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 26],
  })

export default function EasyboxMap({ points, selected, onSelect, fetchLockers }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const fetchRef = useRef(fetchLockers)
  const initialRef = useRef(points)
  const [inView, setInView] = useState<Easybox[]>(() => points)
  const [candidate, setCandidate] = useState<Easybox | null>(selected)
  const [hint, setHint] = useState<string>('')

  useEffect(() => {
    fetchRef.current = fetchLockers
  }, [fetchLockers])

  useEffect(() => {
    const container = containerRef.current
    if (!container || mapRef.current) return
    const map = L.map(container, { scrollWheelZoom: false, attributionControl: true })
    L.tileLayer(TILE_URL, { attribution: TILE_ATTRIBUTION, maxZoom: 19 }).addTo(map)
    layerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    map.on('focus', () => map.scrollWheelZoom.enable())
    map.on('blur', () => map.scrollWheelZoom.disable())

    const start = initialRef.current.filter(located)
    if (start.length) map.fitBounds(L.latLngBounds(start.map((p) => [p.lat, p.lng])), { padding: [32, 32], maxZoom: 15 })
    else map.fitBounds(ROMANIA)

    let controller: AbortController | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = () => {
      if (map.getZoom() < MIN_FETCH_ZOOM) {
        setHint('Apropie harta de zona ta ca să vezi easybox-urile.')
        return
      }
      const b = map.getBounds()
      controller?.abort()
      controller = new AbortController()
      setHint('Se încarcă…')
      const signal = controller.signal
      fetchRef
        .current({ bbox: [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((n) => n.toFixed(4)).join(','), limit: '300' }, signal)
        .then((found) => {
          if (signal.aborted) return
          setInView(found.results)
          setHint(
            !found.results.length
              ? 'Niciun easybox aici. Mută sau depărtează harta.'
              : found.truncated
                ? 'Sunt multe easybox-uri aici: vezi cele din centrul hărții. Apropie harta pentru toate.'
                : 'Apasă un pin ca să vezi easybox-ul.',
          )
        })
        .catch(() => {
          // O cerere anulată (harta s-a mutat din nou) nu e o eroare.
          if (!signal.aborted) setHint('Nu am putut încărca zona. Mută harta ca să reîncerci.')
        })
    }
    map.on('moveend', () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(load, 250)
    })
    load()

    return () => {
      if (timer) clearTimeout(timer)
      controller?.abort()
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  // O căutare nouă (în spatele hărții): harta se mută pe rezultatele ei.
  useEffect(() => {
    const map = mapRef.current
    if (!map || points === initialRef.current) return
    const found = points.filter(located)
    if (found.length) map.fitBounds(L.latLngBounds(found.map((p) => [p.lat, p.lng])), { padding: [32, 32], maxZoom: 15 })
  }, [points])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    layer.clearLayers()
    const drawn = inView.filter(located)
    if (candidate && located(candidate) && !drawn.some((p) => p.lockerId === candidate.lockerId)) drawn.push(candidate)
    for (const point of drawn) {
      const active = point.lockerId === candidate?.lockerId
      // Fără focus pe pinuri: sute de opriri cu Tab în fereastră; de la tastatură, lista e calea.
      const marker = L.marker([point.lat, point.lng], { icon: pin(active), title: point.name, alt: point.name, keyboard: false, zIndexOffset: active ? 1000 : 0 })
      marker.on('click', () => setCandidate(point))
      layer.addLayer(marker)
    }
  }, [inView, candidate])

  return (
    <div className="pl-ebx__map-wrap">
      <div ref={containerRef} className="pl-ebx__map" role="application" aria-label="Harta easybox-urilor" />
      <p className="pl-ebx__status" role="status">
        {hint}
      </p>
      {candidate ? (
        <div className="pl-ebx__candidate">
          <span>
            <b>{candidate.name}</b>
            <span>
              {candidate.address}, {candidate.city}
            </span>
          </span>
          <button type="button" className="pl-btn pl-btn--gold pl-btn--sm" onClick={() => onSelect(candidate)}>
            Alege acest easybox
          </button>
        </div>
      ) : null}
    </div>
  )
}
