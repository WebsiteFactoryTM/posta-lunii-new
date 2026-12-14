import type { CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'

/** Câmpuri doar pentru server: nu se citesc și nu se scriu din admin sau din API. */
const SERVER_ONLY = { read: () => false, create: () => false, update: () => false }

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
    {
      // Contul de pe site (F4): conectare cu un cod de unică folosință trimis pe email.
      // Câmpurile tehnice nu se văd și nu se scriu din admin sau din API: doar serverul
      // le folosește (`lib/account-session.ts`), cu `overrideAccess`.
      name: 'login',
      type: 'group',
      label: 'Contul de pe site',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'lastLoginAt', type: 'date', label: 'Ultima conectare', admin: { readOnly: true, width: '50%', date: { pickerAppearance: 'dayAndTime' } } },
            {
              name: 'inviteSentAt',
              type: 'date',
              label: 'Emailul „Contul tău” trimis la',
              admin: { readOnly: true, width: '50%', date: { pickerAppearance: 'dayAndTime' } },
            },
          ],
        },
        // Codul se păstrează doar ca amprentă (HMAC), niciodată în clar.
        { name: 'codeHash', type: 'text', access: SERVER_ONLY, admin: { hidden: true } },
        { name: 'codeExpiresAt', type: 'date', access: SERVER_ONLY, admin: { hidden: true } },
        { name: 'codeAttempts', type: 'number', defaultValue: 0, access: SERVER_ONLY, admin: { hidden: true } },
        { name: 'codeSentAt', type: 'date', access: SERVER_ONLY, admin: { hidden: true } },
        // Limita de coduri pe oră: începutul ferestrei și câte coduri au plecat în ea.
        { name: 'sendWindowStart', type: 'date', access: SERVER_ONLY, admin: { hidden: true } },
        { name: 'sendCount', type: 'number', defaultValue: 0, access: SERVER_ONLY, admin: { hidden: true } },
        // Crește la „Ieși din cont”: toate sesiunile deschise până atunci devin invalide.
        { name: 'sessionVersion', type: 'number', defaultValue: 0, access: SERVER_ONLY, admin: { hidden: true } },
      ],
    },
    { name: 'notes', type: 'textarea', label: 'Note interne' },
  ],
}
