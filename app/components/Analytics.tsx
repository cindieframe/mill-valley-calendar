'use client'

// app/components/Analytics.tsx
// Starts PostHog once per visit. Rendered in app/layout.tsx so it runs on
// every page; app/lib/analytics.ts decides what is (and isn't) tracked.

import { useEffect } from 'react'
import { initAnalytics } from '../lib/analytics'

export default function Analytics() {
  useEffect(() => { initAnalytics() }, [])
  return null
}
