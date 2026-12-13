/**
 * Sincronizarea easybox-urilor din linia de comandă (aceeași ca cronul de noapte):
 * `pnpm payload run src/seed/sync-lockers.ts`. Apoi o căutare de probă.
 */
import { getPayload } from 'payload'
import config from '@payload-config'

import { searchLockers, syncLockers } from '@/lib/lockers'

const payload = await getPayload({ config })
console.log('sincronizare:', await syncLockers(payload))
const t0 = Date.now()
const text = await searchLockers(payload, { kind: 'text', q: 'timisoara aradului', limit: 5 })
console.log(`text „timisoara aradului”: ${text.length} rezultate în ${Date.now() - t0} ms`, text.slice(0, 2).map((l) => `${l.name} — ${l.address}, ${l.city}`))
const t1 = Date.now()
const box = await searchLockers(payload, { kind: 'bbox', south: 45.73, west: 21.2, north: 45.77, east: 21.26 })
console.log(`cadru Timișoara centru: ${box.length} puncte în ${Date.now() - t1} ms`)
const t2 = Date.now()
const near = await searchLockers(payload, { kind: 'near', lat: 45.7537, lng: 21.2257, limit: 3 })
console.log(`cele mai apropiate de Piața Victoriei: ${Date.now() - t2} ms`, near.map((l) => l.name))
process.exit()
