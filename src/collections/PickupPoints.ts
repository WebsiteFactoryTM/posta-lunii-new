import type { CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'

/**
 * Easybox-urile Sameday, sincronizate noaptea din `GET /api/client/lockers`
 * (Faza 2). Un punct care dispare din răspunsul Sameday devine inactiv, nu se
 * șterge: comenzile vechi îl referă în continuare.
 */
export const PickupPoints: CollectionConfig = {
  slug: 'pickup-points',
  labels: { singular: 'Easybox', plural: 'Easybox-uri' },
  admin: {
    useAsTitle: 'name',
    group: 'Livrare',
    defaultColumns: ['name', 'city', 'county', 'active', 'lastSeenAt'],
    listSearchableFields: ['name', 'city', 'address'],
    description: 'Sincronizate automat din Sameday, în fiecare noapte. Nu se editează de mână.',
  },
  defaultSort: 'name',
  access: {
    create: () => false,
    read: staffOnly,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'externalId', type: 'number', label: 'ID Sameday', required: true, unique: true, index: true },
    { name: 'name', type: 'text', label: 'Nume', required: true, index: true },
    { name: 'address', type: 'text', label: 'Adresă', required: true },
    {
      type: 'row',
      fields: [
        { name: 'city', type: 'text', label: 'Localitate', index: true, admin: { width: '40%' } },
        { name: 'county', type: 'text', label: 'Județ', index: true, admin: { width: '35%' } },
        { name: 'postalCode', type: 'text', label: 'Cod poștal', admin: { width: '25%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'lat', type: 'number', label: 'Latitudine', index: true, admin: { width: '50%' } },
        { name: 'lng', type: 'number', label: 'Longitudine', index: true, admin: { width: '50%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'active', type: 'checkbox', label: 'Activ', defaultValue: true, index: true, admin: { width: '50%' } },
        { name: 'lastSeenAt', type: 'date', label: 'Văzut ultima dată', admin: { width: '50%' } },
      ],
    },
  ],
}
