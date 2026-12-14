'use client'

import { Analytics } from '@vercel/analytics/next'

import { isPrivatePath, withoutQuery } from '@/lib/private-paths'

/** Vercel Web Analytics; pe paginile cu date în adresă (`/cont`, `/dezabonare`) pleacă doar calea. */
export function SiteAnalytics() {
  return (
    <Analytics
      beforeSend={(event) => {
        try {
          return isPrivatePath(new URL(event.url).pathname) ? { ...event, url: withoutQuery(event.url) } : event
        } catch {
          return event
        }
      }}
    />
  )
}
