// app/[town]/preview/page.tsx
// The redesigned calendar, side by side with the current one while it's
// being compared (e.g. /mill-valley/preview vs /mill-valley).
// Not indexed by search engines. To switch over, see CalendarV2.tsx.

import { Suspense } from 'react'
import type { Metadata } from 'next'
import CalendarV2 from '../../components/calendar/CalendarV2'

export const metadata: Metadata = {
  title: 'Townstir — new calendar (preview)',
  robots: { index: false, follow: false },
}

export default function CalendarPreviewPage() {
  return (
    <Suspense fallback={null}>
      <CalendarV2 routeSuffix="/preview" />
    </Suspense>
  )
}
