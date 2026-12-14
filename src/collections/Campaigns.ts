import { sql } from '@payloadcms/db-postgres'
import {
  BlockquoteFeature,
  BoldFeature,
  FixedToolbarFeature,
  HeadingFeature,
  HorizontalRuleFeature,
  InlineToolbarFeature,
  ItalicFeature,
  lexicalEditor,
  LinkFeature,
  OrderedListFeature,
  ParagraphFeature,
  UnderlineFeature,
  UnorderedListFeature,
} from '@payloadcms/richtext-lexical'
import { APIError, type CollectionConfig } from 'payload'

import { staffOnly } from '@/lib/access'
import { CAMPAIGN_CUSTOMER_TYPES, CUSTOMER_TYPES } from '@/lib/customer-type'

/** Ce nu se mai schimbă după ce campania a început să plece. */
const CONTENT_FIELDS = ['subject', 'preheader', 'brand', 'body', 'segment'] as const

/** Ce scrie doar serverul (trimiterea): la o copie (Duplicate) se golesc. */
const SENDING_FIELDS = [
  'totalCount',
  'sentCount',
  'failedCount',
  'skippedCount',
  'startedAt',
  'startedBy',
  'finishedAt',
  'lastError',
  'dryRun',
  'testSentAt',
  'testSentTo',
  'leaseUntil',
] as const

/**
 * Câmpurile trimiterii se scriu doar din server (SQL în `lib/newsletter-send.ts`), nu din
 * formular: un „Salvează” apăsat pe o pagină deschisă de mai demult ar scrie peste ele
 * starea veche (de ex. „Ciornă” peste „Se trimite”).
 */
const SERVER_WRITES = { create: () => false, update: () => false }

/**
 * Textul și filtrele se pot schimba doar cât campania e ciornă: după pornire,
 * câmpurile apar needitabile în admin (hook-ul de mai jos refuză oricum).
 */
const DRAFT_ONLY = { update: ({ doc }: { doc?: { status?: string | null } }) => !doc?.status || doc.status === 'draft' }

/**
 * Campaniile de newsletter (F6, D-09): subiect, conținut, cui trimitem. Se scriu
 * în admin, se probează pe adresa adminului, apoi se trimit (`lib/newsletter-send.ts`).
 * Starea și cifrele trimiterii le scrie doar serverul.
 */
export const Campaigns: CollectionConfig = {
  slug: 'campaigns',
  labels: { singular: 'Campanie', plural: 'Campanii' },
  admin: {
    useAsTitle: 'subject',
    group: 'Newsletter',
    defaultColumns: ['subject', 'brand', 'status', 'sentCount', 'totalCount', 'finishedAt'],
    description: 'Emailurile cu noutăți către clienții abonați. Scrie campania, salveaz-o, trimite-ți o probă, apoi trimite-o.',
  },
  defaultSort: '-createdAt',
  access: {
    create: staffOnly,
    read: staffOnly,
    update: staffOnly,
    delete: staffOnly,
  },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation }) => {
        // O campanie nouă (sau o copie a uneia trimise) pornește mereu de la zero.
        if (operation === 'create') {
          for (const key of SENDING_FIELDS) delete data[key]
          data.status = 'draft'
          return data
        }
        if (!originalDoc || originalDoc.status === 'draft') return data
        for (const key of CONTENT_FIELDS) {
          if (key in data && JSON.stringify(data[key] ?? null) !== JSON.stringify(originalDoc[key] ?? null)) {
            throw new APIError(
              'Campania a început să plece: textul și destinatarii nu se mai schimbă. Pentru o campanie nouă, fă o copie (Duplicate).',
              400,
              undefined,
              true,
            )
          }
        }
        return data
      },
    ],
    // Istoricul trimiterilor rămâne: o campanie care a plecat (fie și parțial) nu se șterge.
    beforeDelete: [
      async ({ id, req }) => {
        const { totalDocs } = await req.payload.count({
          collection: 'newsletter-sends',
          where: { campaign: { equals: id }, status: { in: ['sent', 'sending'] } },
          overrideAccess: true,
          req,
        })
        if (totalDocs) throw new APIError(`Campania a plecat deja la ${totalDocs} clienți și rămâne în istoric.`, 400, undefined, true)
        await req.payload.db.drizzle.execute(sql`DELETE FROM "newsletter_sends" WHERE "campaign_id" = ${Number(id)}`)
      },
    ],
  },
  fields: [
    // Cifrele, „Câți destinatari?”, proba, trimiterea și oprirea.
    { name: 'panel', type: 'ui', admin: { components: { Field: '@/components/admin/CampaignPanel#CampaignPanel' } } },
    {
      type: 'row',
      fields: [
        { name: 'subject', access: DRAFT_ONLY, type: 'text', label: 'Subiect', required: true, maxLength: 150, admin: { width: '65%' } },
        {
          name: 'brand',
          access: DRAFT_ONLY,
          type: 'select',
          label: 'Din partea',
          required: true,
          defaultValue: 'posta-lunii',
          admin: { width: '35%', description: 'Antetul și culorile emailului.' },
          options: [
            { label: 'Poșta Lunii', value: 'posta-lunii' },
            { label: 'Poșta Secretă', value: 'posta-secreta' },
          ],
        },
      ],
    },
    {
      name: 'preheader',
      access: DRAFT_ONLY,
      type: 'text',
      label: 'Textul de după subiect',
      maxLength: 200,
      admin: { description: 'Rândul gri care apare după subiect în lista de emailuri (cam 90 de caractere). Opțional.' },
    },
    {
      name: 'body',
      access: DRAFT_ONLY,
      type: 'richText',
      label: 'Conținut',
      required: true,
      admin: {
        description:
          'Paragrafe, titluri, liste, citate și linkuri. Fără imagini deocamdată. Subsolul cu datele firmei și linkul de dezabonare se pun singure.',
      },
      // Doar ce arată la fel în Gmail, Outlook și pe telefon (vezi `lib/newsletter-email.ts`).
      editor: lexicalEditor({
        features: () => [
          ParagraphFeature(),
          HeadingFeature({ enabledHeadingSizes: ['h2', 'h3'] }),
          BoldFeature(),
          ItalicFeature(),
          UnderlineFeature(),
          LinkFeature({ enabledCollections: [] }),
          UnorderedListFeature(),
          OrderedListFeature(),
          BlockquoteFeature(),
          HorizontalRuleFeature(),
          FixedToolbarFeature(),
          InlineToolbarFeature(),
        ],
      }),
    },
    {
      name: 'segment',
      access: DRAFT_ONLY,
      type: 'group',
      label: 'Cui trimitem',
      admin: {
        description: 'Doar clienților abonați la noutăți: cei dezabonați nu primesc campania, nici dacă sunt aleși.',
      },
      fields: [
        {
          name: 'mode',
          type: 'radio',
          label: 'Destinatarii',
          defaultValue: 'filters',
          required: true,
          admin: { layout: 'horizontal' },
          options: [
            { label: 'După filtre', value: 'filters' },
            { label: 'Doar clienții aleși', value: 'selected' },
          ],
        },
        {
          name: 'recipients',
          type: 'relationship',
          relationTo: 'customers',
          hasMany: true,
          label: 'Clienții aleși',
          // Doar abonații la noutăți se pot alege; la pornire se verifică din nou.
          filterOptions: { 'newsletter.status': { equals: 'subscribed' } },
          admin: {
            allowCreate: false,
            condition: (_, siblingData) => siblingData?.mode === 'selected',
            description: 'Caută după email. Apar doar clienții abonați la noutăți.',
          },
        },
        {
          type: 'row',
          admin: { condition: (_, siblingData) => siblingData?.mode !== 'selected' },
          fields: [
            {
              name: 'lines',
              type: 'select',
              label: 'Produsul',
              hasMany: true,
              admin: { width: '50%' },
              options: [
                { label: 'Poșta Lunii', value: 'posta-lunii' },
                { label: 'Poșta Secretă', value: 'posta-secreta' },
              ],
            },
            {
              name: 'customerTypes',
              type: 'select',
              label: 'Tipul clientului',
              hasMany: true,
              admin: {
                width: '50%',
                description: 'Gol = toți. Abonat = abonament de 12 luni în curs; Neabonat = un plic sau abonament încheiat. Cu un produs ales, socotit pe acel produs.',
              },
              options: CAMPAIGN_CUSTOMER_TYPES.map((value) => ({ label: CUSTOMER_TYPES[value], value })),
            },
          ],
        },
        {
          type: 'row',
          admin: { condition: (_, siblingData) => siblingData?.mode !== 'selected' },
          fields: [
            {
              name: 'variants',
              type: 'select',
              label: 'Ce au cumpărat',
              hasMany: true,
              admin: { width: '50%' },
              options: [
                { label: 'Un singur plic', value: 'lunar' },
                { label: 'Abonament cu plată lunară', value: 'anual-recurent' },
                { label: 'Abonament plătit integral', value: 'anual-integral' },
              ],
            },
            {
              name: 'subscriptionStatuses',
              type: 'select',
              label: 'Starea abonamentului cu plată lunară',
              hasMany: true,
              admin: { width: '50%' },
              options: [
                { label: 'Activ', value: 'active' },
                { label: 'Plată restantă', value: 'past_due' },
                { label: 'Se oprește la final de perioadă', value: 'canceling' },
                { label: 'Anulat', value: 'canceled' },
                { label: 'Încheiat (12 luni)', value: 'completed' },
              ],
            },
          ],
        },
        {
          type: 'row',
          admin: { condition: (_, siblingData) => siblingData?.mode !== 'selected' },
          fields: [
            {
              name: 'deliveryMethods',
              type: 'select',
              label: 'Livrarea',
              hasMany: true,
              admin: { width: '50%' },
              options: [
                { label: 'Poșta Română', value: 'posta-romana' },
                { label: 'Sameday, la adresă', value: 'sameday-home' },
                { label: 'Sameday, la easybox', value: 'sameday-easybox' },
                { label: 'Poșta Română, internațional', value: 'posta-international' },
              ],
            },
            {
              name: 'region',
              type: 'select',
              label: 'Țara',
              defaultValue: 'all',
              required: true,
              admin: { width: '50%' },
              options: [
                { label: 'Oriunde', value: 'all' },
                { label: 'România', value: 'ro' },
                { label: 'În afara României', value: 'abroad' },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Trimiterea',
      admin: { initCollapsed: true },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'status',
              type: 'select',
              label: 'Stare',
              defaultValue: 'draft',
              access: SERVER_WRITES,
              required: true,
              index: true,
              admin: { readOnly: true, width: '25%' },
              options: [
                { label: 'Ciornă', value: 'draft' },
                { label: 'Se trimite', value: 'sending' },
                { label: 'Oprită', value: 'paused' },
                { label: 'Trimisă', value: 'sent' },
              ],
            },
            { name: 'totalCount', access: SERVER_WRITES, type: 'number', label: 'Destinatari', admin: { readOnly: true, width: '15%' } },
            { name: 'sentCount', access: SERVER_WRITES, type: 'number', label: 'Trimise', admin: { readOnly: true, width: '15%' } },
            { name: 'failedCount', access: SERVER_WRITES, type: 'number', label: 'Eșuate', admin: { readOnly: true, width: '15%' } },
            { name: 'skippedCount', access: SERVER_WRITES, type: 'number', label: 'Sărite', admin: { readOnly: true, width: '15%' } },
            { name: 'dryRun', access: SERVER_WRITES, type: 'checkbox', label: 'Simulare', admin: { readOnly: true, width: '15%' } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'startedAt', access: SERVER_WRITES, type: 'date', label: 'Pornită la', admin: { readOnly: true, width: '25%', date: { pickerAppearance: 'dayAndTime' } } },
            { name: 'startedBy', access: SERVER_WRITES, type: 'text', label: 'Pornită de', admin: { readOnly: true, width: '25%' } },
            { name: 'finishedAt', access: SERVER_WRITES, type: 'date', label: 'Terminată la', admin: { readOnly: true, width: '25%', date: { pickerAppearance: 'dayAndTime' } } },
            { name: 'testSentAt', access: SERVER_WRITES, type: 'date', label: 'Ultima probă', admin: { readOnly: true, width: '25%', date: { pickerAppearance: 'dayAndTime' } } },
          ],
        },
        { name: 'testSentTo', access: SERVER_WRITES, type: 'text', label: 'Proba trimisă la', admin: { readOnly: true } },
        { name: 'lastError', access: SERVER_WRITES, type: 'text', label: 'Ultima eroare', admin: { readOnly: true } },
        // Un singur „trimițător” pe campanie odată (`lib/newsletter-send.ts`).
        { name: 'leaseUntil', access: SERVER_WRITES, type: 'date', admin: { hidden: true } },
      ],
    },
  ],
}
