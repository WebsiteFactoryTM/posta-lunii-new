import { APIError, type CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'
import { shipmentEndpoints } from '@/lib/shipments-admin'

/**
 * Expedițiile: un plic pe lună. Se creează la plată — 1 la un plic, 12 la
 * integral, câte una la fiecare plată lunară a abonamentului — cu destinatarul
 * copiat din comandă. AWB-ul Sameday se emite manual, din admin (D-06).
 *
 * `key` = `<comanda>:<nr. plic>` este unic: un plic nu se poate crea de două ori.
 */
/** Câmpurile care nu se schimbă cât plicul are AWB (sunt pe eticheta deja emisă). */
const LOCKED_WITH_AWB = ['carrier', 'deliveryType', 'recipientName', 'recipientPhone', 'country', 'county', 'city', 'postalCode', 'address', 'lockerId']

/** AWB-ul se scrie doar de server (emitere, anulare, „Există”), nu din formular sau API. */
const SERVER_ONLY = { update: () => false }

export const Shipments: CollectionConfig = {
  slug: 'shipments',
  labels: { singular: 'Expediție', plural: 'Expediții' },
  admin: {
    useAsTitle: 'key',
    group: 'Comenzi',
    defaultColumns: ['edition', 'order', 'sequence', 'carrier', 'deliveryType', 'status', 'awb'],
    description: 'Câte un plic pe lună, pe fiecare comandă. Filtrează după ediție pentru expedițiile lunii.',
    listSearchableFields: ['key', 'awb', 'recipientName', 'edition'],
    components: {
      // „Expedițiile lunii”: sumarul ediției, emiterea în lot, etichetele, exportul Poșta Română.
      beforeListTable: ['@/components/admin/ShipmentsMonth#ShipmentsMonth'],
    },
  },
  endpoints: shipmentEndpoints,
  defaultSort: '-edition',
  hooks: {
    // Un plic cu AWB emis nu se mai mută, nu se readuce la „De expediat” și nu se anulează
    // din formular: AWB-ul s-ar pierde, iar coletul ar rămâne activ la Sameday.
    beforeChange: [
      ({ data, originalDoc, operation }) => {
        if (operation !== 'update' || !originalDoc?.awb) return data
        const changed = (field: string) => field in data && data[field] !== undefined && String(data[field] ?? '') !== String(originalDoc[field] ?? '')
        const moved = LOCKED_WITH_AWB.filter(changed)
        if (moved.length || (changed('status') && (data.status === 'pending' || data.status === 'canceled'))) {
          throw new APIError(`Plicul are AWB-ul ${originalDoc.awb}. Anulează întâi AWB-ul (butonul „Anulează AWB”), apoi modifică plicul.`, 400, undefined, true)
        }
        return data
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        const shipment = await req.payload.findByID({ collection: 'shipments', id, depth: 0, overrideAccess: true, req, disableErrors: true })
        if (shipment?.awb) throw new APIError(`Plicul are AWB-ul ${shipment.awb}. Anulează întâi AWB-ul, apoi șterge plicul.`, 400, undefined, true)
      },
    ],
  },
  access: {
    create: () => false,
    read: staffOnly,
    update: staffOnly,
    delete: staffOnly,
  },
  fields: [
    // Panoul AWB (doar la Sameday): emite, etichetă, anulează.
    { name: 'awbPanel', type: 'ui', admin: { components: { Field: '@/components/admin/ShipmentAwbPanel#ShipmentAwbPanel' } } },
    {
      type: 'row',
      fields: [
        { name: 'order', type: 'relationship', relationTo: 'orders', label: 'Comanda', required: true, index: true, admin: { readOnly: true, width: '40%' } },
        { name: 'edition', type: 'text', label: 'Ediția (AAAA-LL)', required: true, index: true, admin: { readOnly: true, width: '30%' } },
        { name: 'sequence', type: 'number', label: 'Plicul nr.', required: true, admin: { readOnly: true, width: '30%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'customer', type: 'relationship', relationTo: 'customers', label: 'Client', index: true, admin: { readOnly: true, width: '50%' } },
        { name: 'payment', type: 'relationship', relationTo: 'payments', label: 'Plata', admin: { readOnly: true, width: '50%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'carrier',
          type: 'select',
          label: 'Curier',
          required: true,
          defaultValue: 'posta-romana',
          index: true,
          admin: { width: '34%' },
          options: [
            { label: 'Poșta Română', value: 'posta-romana' },
            { label: 'Sameday', value: 'sameday' },
          ],
        },
        {
          name: 'deliveryType',
          type: 'select',
          label: 'Livrare',
          required: true,
          defaultValue: 'home',
          admin: { width: '33%' },
          options: [
            { label: 'La adresă', value: 'home' },
            { label: 'La easybox', value: 'easybox' },
            { label: 'Internațional', value: 'international' },
          ],
        },
        {
          name: 'status',
          type: 'select',
          label: 'Stare',
          required: true,
          defaultValue: 'pending',
          index: true,
          admin: { width: '33%' },
          options: [
            { label: 'De expediat', value: 'pending' },
            { label: 'AWB emis', value: 'awb-issued' },
            { label: 'Expediat', value: 'sent' },
            { label: 'Livrat', value: 'delivered' },
            { label: 'Anulat', value: 'canceled' },
          ],
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Destinatar',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'recipientName', type: 'text', label: 'Nume', admin: { width: '40%' } },
            { name: 'recipientPhone', type: 'text', label: 'Telefon', admin: { width: '30%' } },
            { name: 'recipientEmail', type: 'email', label: 'Email', admin: { width: '30%' } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'country', type: 'text', label: 'Țara (cod)', defaultValue: 'RO', admin: { width: '15%' } },
            { name: 'county', type: 'text', label: 'Județ', admin: { width: '25%' } },
            { name: 'city', type: 'text', label: 'Localitate', admin: { width: '35%' } },
            { name: 'postalCode', type: 'text', label: 'Cod poștal', admin: { width: '25%' } },
          ],
        },
        { name: 'address', type: 'textarea', label: 'Adresa (stradă, număr, bloc, apartament)' },
        {
          type: 'row',
          fields: [
            { name: 'lockerId', type: 'number', label: 'Easybox (ID Sameday)', admin: { width: '25%' } },
            { name: 'lockerName', type: 'text', label: 'Easybox', admin: { width: '35%' } },
            { name: 'lockerAddress', type: 'text', label: 'Adresa easybox-ului', admin: { width: '40%' } },
          ],
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'AWB',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'awb', type: 'text', label: 'AWB', index: true, access: SERVER_ONLY, admin: { readOnly: true, width: '40%' } },
            { name: 'awbIssuedAt', type: 'date', label: 'Emis la', access: SERVER_ONLY, admin: { readOnly: true, width: '35%' } },
            { name: 'dryRun', type: 'checkbox', label: 'Simulare', access: SERVER_ONLY, admin: { readOnly: true, width: '25%' } },
          ],
        },
        { name: 'awbError', type: 'textarea', label: 'Ultima eroare', access: SERVER_ONLY, admin: { readOnly: true } },
      ],
    },
    { name: 'notes', type: 'textarea', label: 'Note interne' },
    { name: 'key', type: 'text', label: 'Cheie', required: true, unique: true, index: true, admin: { readOnly: true, position: 'sidebar' } },
  ],
}
