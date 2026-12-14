import { APIError, type CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'
import { deliveryChanged, refreshPendingShipments } from '@/lib/records'
import type { Order } from '@/payload-types'

/**
 * Comenzile: o comandă = o achiziție (un plic, un abonament sau un integral).
 *
 * Se scriu doar de pe server, cu `overrideAccess`: din webhook-ul Stripe
 * (comenzile prin Payment Links și cele de pe site, după plată), din pagina de
 * comandă (ciorna dinaintea plății, `paymentStatus: pending`) și din import.
 * Plățile lunare ale abonamentelor sunt în `payments`, plicurile în `shipments`.
 * Din admin se pot urmări (stare, note) și șterge comenzile de test.
 */
export const Orders: CollectionConfig = {
  slug: 'orders',
  labels: { singular: 'Comandă', plural: 'Comenzi' },
  admin: {
    useAsTitle: 'reference',
    group: 'Comenzi',
    defaultColumns: ['reference', 'productLine', 'name', 'variant', 'deliveryMethod', 'amount', 'paymentStatus', 'status', 'createdAt'],
    listSearchableFields: ['reference', 'email', 'name'],
    description: 'Comenzile primite. Plățile lunare sunt în Plăți, plicurile de trimis în Expediții.',
  },
  defaultSort: '-createdAt',
  hooks: {
    // Adresa sau easybox-ul corectate pe comandă ajung și pe plicurile încă neexpediate.
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || !previousDoc || !deliveryChanged(doc as Order, previousDoc as Order)) return doc
        const updated = await refreshPendingShipments(req.payload, doc as Order, req)
        if (updated) req.payload.logger.info(`[posta-lunii] comanda ${doc.reference}: destinatarul actualizat pe ${updated} plicuri neexpediate`)
        return doc
      },
    ],
    // O comandă cu plăți sau plicuri nu se șterge: plățile și plicurile (AWB-uri,
    // facturi) ar rămâne fără comandă. Se pot șterge doar ciornele și comenzile goale.
    beforeDelete: [
      async ({ id, req }) => {
        const where = { order: { equals: id } }
        const [payments, shipments] = await Promise.all([
          req.payload.count({ collection: 'payments', where, overrideAccess: true, req }),
          req.payload.count({ collection: 'shipments', where, overrideAccess: true, req }),
        ])
        if (payments.totalDocs || shipments.totalDocs) {
          throw new APIError(`Comanda are ${payments.totalDocs} plăți și ${shipments.totalDocs} plicuri; nu se poate șterge. Schimbă-i starea în „Anulată”.`, 400, undefined, true)
        }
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
    // Fișa comenzii: către cine, ce, cât, plicurile cu AWB-ul lor, plățile (D-06).
    { name: 'orderSheet', type: 'ui', admin: { components: { Field: '@/components/admin/OrderSheet#OrderSheet' } } },
    {
      type: 'row',
      fields: [
        { name: 'reference', type: 'text', label: 'Număr comandă', required: true, unique: true, admin: { readOnly: true, width: '50%' } },
        {
          name: 'status',
          type: 'select',
          label: 'Stare',
          defaultValue: 'new',
          admin: { width: '50%' },
          options: [
            { label: 'Nouă', value: 'new' },
            { label: 'Activă / în livrare', value: 'active' },
            { label: 'Finalizată', value: 'done' },
            { label: 'Anulată / rambursată', value: 'cancelled' },
          ],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          // Din metadata Stripe `linie` (sau din referința butonului de pe site).
          name: 'productLine',
          type: 'select',
          label: 'Produs',
          defaultValue: 'posta-lunii',
          admin: { readOnly: true, width: '34%' },
          options: [
            { label: 'Poșta Lunii', value: 'posta-lunii' },
            { label: 'Poșta Secretă', value: 'posta-secreta' },
          ],
        },
        {
          name: 'paymentStatus',
          type: 'select',
          label: 'Plata',
          // Comenzile existente au fost create doar după plată.
          defaultValue: 'paid',
          index: true,
          admin: { readOnly: true, width: '33%' },
          options: [
            { label: 'În așteptare', value: 'pending' },
            { label: 'Plătită', value: 'paid' },
            { label: 'Eșuată', value: 'failed' },
            { label: 'Rambursată', value: 'refunded' },
          ],
        },
        {
          name: 'source',
          type: 'select',
          label: 'Sursa',
          defaultValue: 'payment-link',
          admin: { readOnly: true, width: '33%' },
          options: [
            { label: 'Comandă pe site', value: 'site' },
            { label: 'Link de plată Stripe', value: 'payment-link' },
            { label: 'Import', value: 'import' },
          ],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'variant',
          type: 'select',
          label: 'Varianta',
          admin: { readOnly: true, width: '34%' },
          options: [
            { label: 'Lunar (un plic)', value: 'lunar' },
            { label: 'Anual, plată recurentă', value: 'anual-recurent' },
            { label: 'Anual, plată integrală', value: 'anual-integral' },
          ],
        },
        { name: 'amount', type: 'number', label: 'Încasat la comandă', admin: { readOnly: true, width: '33%' } },
        { name: 'currency', type: 'text', label: 'Monedă', admin: { readOnly: true, width: '33%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'planAmount', type: 'number', label: 'Plan (pe plată)', admin: { readOnly: true, width: '25%' } },
        { name: 'shippingAmount', type: 'number', label: 'Transport (pe plată)', admin: { readOnly: true, width: '25%' } },
        { name: 'discountAmount', type: 'number', label: 'Reducere', admin: { readOnly: true, width: '25%' } },
        { name: 'couponCode', type: 'text', label: 'Cod reducere', admin: { readOnly: true, width: '25%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'monthlyAmount',
          type: 'number',
          label: 'Plata lunară următoare',
          admin: { readOnly: true, width: '25%', description: 'La abonament: cât se retrage lunar după prima plată (cu transport și reducere).' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'customer', type: 'relationship', relationTo: 'customers', label: 'Client', index: true, admin: { readOnly: true, width: '34%' } },
        { name: 'name', type: 'text', label: 'Nume', admin: { readOnly: true, width: '33%' } },
        { name: 'email', type: 'email', label: 'Email', index: true, admin: { readOnly: true, width: '33%' } },
      ],
    },
    { name: 'phone', type: 'text', label: 'Telefon', admin: { readOnly: true } },
    {
      name: 'deliveryMethod',
      type: 'select',
      label: 'Livrare',
      defaultValue: 'posta-romana',
      index: true,
      options: [
        { label: 'Poșta Română', value: 'posta-romana' },
        { label: 'Sameday, la adresă', value: 'sameday-home' },
        { label: 'Sameday, la easybox', value: 'sameday-easybox' },
        { label: 'Poșta Română, internațional', value: 'posta-international' },
      ],
    },
    {
      name: 'delivery',
      type: 'group',
      label: 'Adresa de livrare',
      admin: { description: 'Pentru comenzile noi. La comenzile vechi, adresa e în câmpul text de mai jos.' },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'country', type: 'text', label: 'Țara (cod)', defaultValue: 'RO', admin: { width: '15%' } },
            { name: 'county', type: 'text', label: 'Județ / regiune', admin: { width: '25%' } },
            { name: 'city', type: 'text', label: 'Localitate', admin: { width: '35%' } },
            { name: 'postalCode', type: 'text', label: 'Cod poștal', admin: { width: '25%' } },
          ],
        },
        { name: 'street', type: 'text', label: 'Strada și numărul' },
        { name: 'details', type: 'text', label: 'Bloc, scară, etaj, apartament' },
        {
          type: 'row',
          fields: [
            { name: 'pickupPoint', type: 'relationship', relationTo: 'pickup-points', label: 'Easybox', admin: { width: '25%' } },
            { name: 'lockerId', type: 'number', label: 'Easybox (ID Sameday)', admin: { width: '20%' } },
            { name: 'lockerName', type: 'text', label: 'Nume easybox', admin: { width: '25%' } },
            { name: 'lockerAddress', type: 'text', label: 'Adresa easybox-ului', admin: { width: '30%' } },
          ],
        },
      ],
    },
    { name: 'shippingAddress', type: 'textarea', label: 'Adresa de livrare (text)', admin: { readOnly: true } },
    {
      type: 'collapsible',
      label: 'Abonament și plicuri',
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'subscriptionStatus',
              type: 'select',
              label: 'Abonament',
              admin: { readOnly: true, width: '25%' },
              options: [
                { label: 'Activ', value: 'active' },
                { label: 'Plată restantă', value: 'past_due' },
                { label: 'Se oprește la final de perioadă', value: 'canceling' },
                { label: 'Anulat', value: 'canceled' },
                { label: 'Încheiat (12 luni)', value: 'completed' },
              ],
            },
            { name: 'envelopesTotal', type: 'number', label: 'Plicuri în total', admin: { readOnly: true, width: '25%' } },
            { name: 'firstEdition', type: 'text', label: 'Prima ediție (AAAA-LL)', admin: { readOnly: true, width: '25%' } },
            { name: 'renewalReminderSentAt', type: 'date', label: 'Reamintire trimisă la', admin: { readOnly: true, width: '25%' } },
          ],
        },
        {
          name: 'items',
          type: 'array',
          label: 'Linii',
          admin: { readOnly: true, initCollapsed: true },
          fields: [
            {
              type: 'row',
              fields: [
                {
                  name: 'kind',
                  type: 'select',
                  label: 'Tip',
                  required: true,
                  admin: { width: '20%' },
                  options: [
                    { label: 'Plan', value: 'plan' },
                    { label: 'Transport', value: 'shipping' },
                    { label: 'Reducere', value: 'discount' },
                    { label: 'Produs', value: 'product' },
                  ],
                },
                { name: 'name', type: 'text', label: 'Denumire', required: true, admin: { width: '40%' } },
                { name: 'quantity', type: 'number', label: 'Cantitate', defaultValue: 1, admin: { width: '15%' } },
                { name: 'unitAmount', type: 'number', label: 'Preț unitar', admin: { width: '25%' } },
              ],
            },
          ],
        },
      ],
    },
    { name: 'notes', type: 'textarea', label: 'Note interne' },
    {
      type: 'collapsible',
      label: 'Detalii tehnice',
      admin: { initCollapsed: true },
      fields: [
        // Opțional: ciornele de pe site nu au încă sesiune. Rămâne unic.
        { name: 'stripeSessionId', type: 'text', label: 'Sesiune Stripe', unique: true, index: true, admin: { readOnly: true } },
        {
          type: 'row',
          fields: [
            { name: 'stripeCustomerId', type: 'text', label: 'Client Stripe', admin: { readOnly: true, width: '50%' } },
            { name: 'stripeSubscriptionId', type: 'text', label: 'Abonament Stripe', index: true, admin: { readOnly: true, width: '50%' } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'livemode', type: 'checkbox', label: 'Plată reală (live)', admin: { readOnly: true, width: '34%' } },
            { name: 'customerEmailSent', type: 'checkbox', label: 'Email client trimis', admin: { readOnly: true, width: '33%' } },
            { name: 'adminEmailSent', type: 'checkbox', label: 'Email admin trimis', admin: { readOnly: true, width: '33%' } },
          ],
        },
        // Cine a „luat” trimiterea emailurilor comenzii (o singură dată, vezi `claimOrderEmails`).
        { name: 'emailsClaimedAt', type: 'date', admin: { hidden: true } },
        {
          // Alegerea de pe `/comanda` (F6); se aplică pe client la plată (`upsertCustomer`).
          // Goală la comenzile din Payment Links și din import: acolo nu s-a întrebat nimic.
          name: 'newsletter',
          type: 'select',
          label: 'Noutăți pe email (alegerea de la comandă)',
          admin: { readOnly: true },
          options: [
            { label: 'Acceptate (nu a bifat „Nu vreau”)', value: 'accepted' },
            { label: 'Refuzate', value: 'declined' },
          ],
        },
        {
          name: 'meta',
          type: 'group',
          label: 'Meta (Pixel / Conversions API)',
          fields: [
            {
              type: 'row',
              fields: [
                { name: 'marketingConsent', type: 'checkbox', label: 'Acord marketing', admin: { readOnly: true, width: '34%' } },
                { name: 'fbp', type: 'text', label: '_fbp', admin: { readOnly: true, width: '33%' } },
                { name: 'fbc', type: 'text', label: '_fbc', admin: { readOnly: true, width: '33%' } },
              ],
            },
          ],
        },
      ],
    },
  ],
}
