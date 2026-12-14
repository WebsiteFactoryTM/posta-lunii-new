import type { CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'

/**
 * Cui a plecat fiecare campanie: un rând pe client, creat la pornirea campaniei
 * (lista destinatarilor e fixată atunci). Rândul e și cheia care împiedică
 * dublurile: un client apare o singură dată într-o campanie, iar un lot
 * întrerupt se retrimite cu aceeași cheie de idempotență la Resend.
 * Se scrie doar de server (`lib/newsletter-send.ts`).
 */
export const NewsletterSends: CollectionConfig = {
  slug: 'newsletter-sends',
  labels: { singular: 'Trimitere', plural: 'Trimiteri' },
  admin: {
    useAsTitle: 'email',
    group: 'Newsletter',
    defaultColumns: ['email', 'campaign', 'status', 'sentAt', 'error'],
    listSearchableFields: ['email'],
    description: 'Cui a plecat fiecare campanie. Se completează singur la trimitere.',
  },
  defaultSort: '-createdAt',
  indexes: [
    { fields: ['campaign', 'customer'], unique: true },
    { fields: ['campaign', 'status'] },
  ],
  access: {
    read: staffOnly,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'campaign', type: 'relationship', relationTo: 'campaigns', label: 'Campania', required: true, index: true, admin: { width: '40%' } },
        { name: 'customer', type: 'relationship', relationTo: 'customers', label: 'Client', required: true, index: true, admin: { width: '30%' } },
        { name: 'email', type: 'text', label: 'Email', required: true, admin: { width: '30%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'status',
          type: 'select',
          label: 'Stare',
          required: true,
          defaultValue: 'pending',
          admin: { width: '25%' },
          options: [
            { label: 'În așteptare', value: 'pending' },
            { label: 'Se trimite', value: 'sending' },
            { label: 'Trimis', value: 'sent' },
            { label: 'Eșuat', value: 'failed' },
            { label: 'Sărit', value: 'skipped' },
          ],
        },
        { name: 'sentAt', type: 'date', label: 'Trimis la', admin: { width: '25%', date: { pickerAppearance: 'dayAndTime' } } },
        { name: 'resendId', type: 'text', label: 'ID Resend', admin: { width: '25%' } },
        { name: 'error', type: 'text', label: 'Motiv', admin: { width: '25%' } },
      ],
    },
    // Lotul în care a plecat (cheia de idempotență la Resend) și când a fost luat.
    { name: 'batch', type: 'text', index: true, admin: { hidden: true } },
    { name: 'claimedAt', type: 'date', admin: { hidden: true } },
  ],
}
