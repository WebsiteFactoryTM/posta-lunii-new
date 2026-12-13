import type { CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'

/**
 * Clienții: o persoană = un email. Se creează din webhook-ul Stripe (la prima
 * plată), din pagina de comandă și din importul clienților existenți. Emailul
 * se păstrează mereu cu litere mici, ca aceeași persoană să nu apară de două ori.
 */
export const Customers: CollectionConfig = {
  slug: 'customers',
  labels: { singular: 'Client', plural: 'Clienți' },
  admin: {
    useAsTitle: 'email',
    group: 'Comenzi',
    defaultColumns: ['email', 'name', 'phone', 'country', 'createdAt'],
    listSearchableFields: ['email', 'name', 'phone'],
  },
  defaultSort: '-createdAt',
  access: {
    create: staffOnly,
    read: staffOnly,
    update: staffOnly,
    delete: staffOnly,
  },
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (data && typeof data.email === 'string') data.email = data.email.trim().toLowerCase()
        return data
      },
    ],
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'email', type: 'email', label: 'Email', required: true, unique: true, index: true, admin: { width: '40%' } },
        { name: 'name', type: 'text', label: 'Nume', admin: { width: '35%' } },
        { name: 'phone', type: 'text', label: 'Telefon', admin: { width: '25%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'country', type: 'text', label: 'Țara (cod)', defaultValue: 'RO', admin: { width: '25%' } },
        {
          name: 'stripeCustomerId',
          type: 'text',
          label: 'Client Stripe',
          index: true,
          admin: { readOnly: true, width: '75%' },
        },
      ],
    },
    {
      name: 'newsletter',
      type: 'group',
      label: 'Newsletter',
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'status',
              type: 'select',
              label: 'Stare',
              defaultValue: 'subscribed',
              admin: { width: '50%' },
              options: [
                { label: 'Abonat', value: 'subscribed' },
                { label: 'Dezabonat', value: 'unsubscribed' },
              ],
            },
            { name: 'unsubscribedAt', type: 'date', label: 'Dezabonat la', admin: { readOnly: true, width: '50%' } },
          ],
        },
        // Pentru linkul de dezabonare dintr-un click. Se generează la creare (vezi `customers.ts`).
        { name: 'unsubscribeToken', type: 'text', unique: true, index: true, admin: { hidden: true } },
      ],
    },
    { name: 'notes', type: 'textarea', label: 'Note interne' },
  ],
}
