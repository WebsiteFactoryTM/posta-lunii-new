import type { CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'
import { paymentEndpoints } from '@/lib/payments-admin'

/**
 * Plățile: fiecare încasare, inclusiv plățile lunare ale abonamentelor. Se
 * creează doar din webhook-ul Stripe (și din import), o singură dată per plată:
 * `stripeKey` este unic — factura Stripe (`in_…`) la abonamente, plata
 * (`pi_…`) la plățile unice.
 *
 * Aici stă și starea facturii SmartBill a plății (Faza 3).
 */
export const Payments: CollectionConfig = {
  slug: 'payments',
  labels: { singular: 'Plată', plural: 'Plăți' },
  admin: {
    useAsTitle: 'stripeKey',
    group: 'Comenzi',
    defaultColumns: ['paidAt', 'order', 'customer', 'kind', 'sequence', 'amount', 'invoiceStatus'],
    description: 'Fiecare încasare: prima plată a comenzii și plățile lunare ale abonamentelor.',
    components: { beforeList: ['@/components/admin/InvoiceBacklog#InvoiceBacklog'] },
  },
  defaultSort: '-paidAt',
  // O comandă nu are două plăți cu același număr: două livrări simultane ale unor plăți diferite
  // nu primesc același plic (a doua eșuează, Stripe o reîncearcă și primește numărul corect).
  indexes: [{ fields: ['order', 'sequence'], unique: true }],
  endpoints: paymentEndpoints,
  access: {
    create: () => false,
    read: staffOnly,
    update: staffOnly,
    delete: staffOnly,
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'order', type: 'relationship', relationTo: 'orders', label: 'Comanda', required: true, index: true, admin: { readOnly: true, width: '50%' } },
        { name: 'customer', type: 'relationship', relationTo: 'customers', label: 'Client', index: true, admin: { readOnly: true, width: '50%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'kind',
          type: 'select',
          label: 'Tip',
          required: true,
          defaultValue: 'initial',
          admin: { readOnly: true, width: '25%' },
          options: [
            { label: 'Prima plată', value: 'initial' },
            { label: 'Plată lunară', value: 'renewal' },
          ],
        },
        { name: 'sequence', type: 'number', label: 'Plata nr.', admin: { readOnly: true, width: '15%' } },
        { name: 'amount', type: 'number', label: 'Suma', required: true, admin: { readOnly: true, width: '20%' } },
        { name: 'currency', type: 'text', label: 'Monedă', defaultValue: 'RON', admin: { readOnly: true, width: '15%' } },
        { name: 'paidAt', type: 'date', label: 'Plătită la', required: true, index: true, admin: { readOnly: true, width: '25%', date: { pickerAppearance: 'dayAndTime' } } },
      ],
    },
    {
      name: 'invoiceStatus',
      type: 'select',
      label: 'Factura',
      defaultValue: 'none',
      index: true,
      options: [
        { label: 'Neemisă', value: 'none' },
        { label: 'Se emite…', value: 'issuing' },
        { label: 'Emisă', value: 'issued' },
        { label: 'Eroare', value: 'failed' },
        { label: 'De verificat în SmartBill', value: 'needs-check' },
        { label: 'Nu se emite', value: 'skipped' },
      ],
    },
    {
      name: 'invoice',
      type: 'group',
      label: 'Factura SmartBill',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'series', type: 'text', label: 'Seria', admin: { readOnly: true, width: '20%' } },
            { name: 'number', type: 'text', label: 'Numărul', admin: { readOnly: true, width: '20%' } },
            { name: 'issuedAt', type: 'date', label: 'Emisă la', admin: { readOnly: true, width: '30%' } },
            { name: 'emailSentAt', type: 'date', label: 'Trimisă clientului la', admin: { readOnly: true, width: '30%' } },
          ],
        },
        { name: 'error', type: 'textarea', label: 'Ultima eroare / motiv', admin: { readOnly: true } },
        {
          type: 'row',
          fields: [
            { name: 'attempts', type: 'number', label: 'Încercări', defaultValue: 0, admin: { readOnly: true, width: '34%' } },
            { name: 'retryable', type: 'checkbox', label: 'Se reîncearcă automat', admin: { readOnly: true, width: '33%' } },
            { name: 'dryRun', type: 'checkbox', label: 'Simulată (SMARTBILL_DRY_RUN)', admin: { readOnly: true, width: '33%' } },
          ],
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Detalii tehnice',
      admin: { initCollapsed: true },
      fields: [
        { name: 'stripeKey', type: 'text', label: 'Cheie Stripe', required: true, unique: true, index: true, admin: { readOnly: true } },
        {
          type: 'row',
          fields: [
            { name: 'stripeInvoiceId', type: 'text', label: 'Factura Stripe', index: true, admin: { readOnly: true, width: '50%' } },
            { name: 'stripePaymentIntentId', type: 'text', label: 'Payment Intent', index: true, admin: { readOnly: true, width: '50%' } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'refundedAmount', type: 'number', label: 'Rambursat', admin: { readOnly: true, width: '34%' } },
            { name: 'refundedAt', type: 'date', label: 'Rambursat la', admin: { readOnly: true, width: '33%' } },
            { name: 'livemode', type: 'checkbox', label: 'Plată reală (live)', admin: { readOnly: true, width: '33%' } },
          ],
        },
      ],
    },
  ],
}
