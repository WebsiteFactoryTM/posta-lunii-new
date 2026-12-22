import type { CollectionConfig, FieldHook } from 'payload'

import { isStaff, staffOnly } from '@/lib/access'
import { CUSTOMER_TYPES } from '@/lib/customer-type'
import { customerEndpoints } from '@/lib/customers-admin'

/** Câmpuri doar pentru server: nu se citesc și nu se scriu din admin sau din API. */
const SERVER_ONLY = { read: () => false, create: () => false, update: () => false }

/**
 * Când se schimbă starea newsletterului: data abonării / dezabonării și, dacă
 * schimbarea vine din admin, temeiul „Pus din admin”. Serverul (cont, pagina de
 * dezabonare, comanda) trimite el temeiul. Fără schimbare de stare: nimic.
 */
const newsletterStatusChange: FieldHook = ({ value, previousValue, siblingData, previousSiblingDoc, req }) => {
  if (value === undefined || value === previousValue) return value
  const now = new Date().toISOString()
  if (value === 'subscribed') {
    siblingData.subscribedAt = now
    siblingData.unsubscribedAt = null
    if (isStaff(req) && (siblingData.source == null || siblingData.source === previousSiblingDoc?.source)) siblingData.source = 'admin'
  } else if (value === 'unsubscribed') {
    siblingData.unsubscribedAt = now
  }
  return value
}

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
    defaultColumns: ['email', 'name', 'customerType', 'phone', 'country', 'createdAt'],
    listSearchableFields: ['email', 'name', 'phone'],
  },
  defaultSort: '-createdAt',
  endpoints: customerEndpoints,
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
      // Se calculează din comenzi (`lib/customer-type.ts`): la fiecare plată sau schimbare
      // de abonament (webhook-ul Stripe), la expedierea plicurilor și zilnic (cron).
      name: 'customerType',
      type: 'select',
      label: 'Tipul clientului',
      defaultValue: 'none',
      index: true,
      access: { create: () => false, update: () => false },
      admin: {
        position: 'sidebar',
        readOnly: true,
        description:
          'Se calculează singur din comenzi. Abonat: abonament de 12 luni în curs. Neabonat: a cumpărat un plic sau abonamentul s-a încheiat. Client: doar cumpărături din magazin.',
      },
      options: Object.entries(CUSTOMER_TYPES).map(([value, label]) => ({ label, value })),
    },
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
      // F6: stările și temeiul sunt descrise în `lib/newsletter.ts`.
      name: 'newsletter',
      type: 'group',
      label: 'Newsletter',
      admin: {
        description:
          'Abonează de mână doar clienții care au cerut-o (de exemplu pe email). Dezabonarea nu oprește emailurile despre comenzi și facturi.',
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'status',
              type: 'select',
              label: 'Stare',
              defaultValue: 'none',
              index: true,
              admin: { width: '28%' },
              options: [
                { label: 'Abonat', value: 'subscribed' },
                { label: 'Dezabonat', value: 'unsubscribed' },
                { label: 'Fără acord (doar emailuri despre comenzi)', value: 'none' },
              ],
              hooks: { beforeChange: [newsletterStatusChange] },
            },
            {
              name: 'source',
              type: 'select',
              label: 'Temei',
              admin: { readOnly: true, width: '28%' },
              options: [
                { label: 'Comandă pe site (fără refuz)', value: 'checkout' },
                { label: 'Client dinainte de lansare', value: 'existing' },
                { label: 'La cererea clientului, pe site', value: 'account' },
                { label: 'Pus din admin', value: 'admin' },
              ],
            },
            { name: 'subscribedAt', type: 'date', label: 'Abonat la', admin: { readOnly: true, width: '22%' } },
            { name: 'unsubscribedAt', type: 'date', label: 'Dezabonat la', admin: { readOnly: true, width: '22%' } },
          ],
        },
        // Pentru linkul de dezabonare. Se pune la creare (`upsertCustomer`) și, pentru
        // clienții creați altfel, la pornirea unei campanii (`lib/newsletter-send.ts`).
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
        // „Trimite invitația în cont”: de mână, pentru un singur client (`lib/account-invite.ts`).
        { name: 'invite', type: 'ui', admin: { components: { Field: '@/components/admin/AccountInvite#AccountInvite' } } },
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
