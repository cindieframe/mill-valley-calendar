// app/lib/analytics.ts
// Townstir analytics (PostHog). One place for setup and for the list of
// events we record, so every page names events the same way.
//
// Privacy choices:
// - Cookieless: no cookies or local storage. PostHog counts visitors with a
//   privacy-preserving hash on its servers. (Requires "Cookieless tracking"
//   to be turned on in PostHog → Settings → Project, or events are dropped.)
// - No autocapture and no session recording: only the events listed below.
// - Admin, org dashboard and auth pages are never tracked.
// - Only the live site (townstir.com) sends data; local dev and Vercel
//   preview deployments send nothing.

import posthog from 'posthog-js'

// Project API key: public by design (it ships in every page). Not a secret.
const POSTHOG_KEY = 'phc_qHp7Fpyde6sXGKrC9tngGGfAiXEgxnCJdG8EGqHsa3CQ'
const POSTHOG_HOST = 'https://us.i.posthog.com'

const UNTRACKED_PATHS = ['/admin', '/org/dashboard', '/org/login', '/org/signup', '/auth']

let started = false

function isLiveSite(): boolean {
  if (typeof window === 'undefined') return false
  const h = window.location.hostname
  return h === 'townstir.com' || h === 'www.townstir.com'
}

function isUntracked(path: string): boolean {
  return UNTRACKED_PATHS.some(p => path === p || path.startsWith(p + '/'))
}

export function initAnalytics() {
  if (started || !isLiveSite()) return
  started = true
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST,
    cookieless_mode: 'always',
    person_profiles: 'identified_only',
    capture_pageview: 'history_change', // counts Next.js page changes too
    capture_pageleave: true,
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    before_send: (event) => {
      if (!event) return null
      const path = (event.properties?.$pathname as string | undefined) ?? window.location.pathname
      return isUntracked(path) ? null : event
    },
  })
}

// Every event Townstir records. Add new ones here so names stay consistent.
export type AnalyticsEvent =
  | 'search'                  // { query, source: 'calendar' | 'landing', town, voice? }
  | 'search_cleared'          // { town }
  | 'date_filter'             // { value: 'today' | 'tomorrow' | 'weekend' | 'all' | 'pick', town }
  | 'dates_picked'            // { days: number, town }
  | 'category_filter'         // { category, on: boolean, town }
  | 'category_filter_cleared' // { town }
  | 'tag_filter'              // { tag, on: boolean, town }
  | 'org_filter'              // { set: boolean, town }  (org name not sent)
  | 'filters_cleared'         // { town }
  | 'filter_drawer_opened'    // { town }  (phone "Filters" button)
  | 'town_changed'            // { from, to, source: 'calendar' | 'landing' }
  | 'event_clicked'           // { event_id, position, days_ahead, source, town }
  | 'event_expanded'          // { event_id, position, days_ahead, town }  (new calendar: details opened in the list)
  | 'browse_all_clicked'      // { town }  (landing page)
  | 'post_event_clicked'      // { town }
  | 'event_action'            // { action, event_id }  (event detail page buttons)
  | 'no_results'              // { town, view, filters: number, searched: boolean }

export function track(event: AnalyticsEvent, props: Record<string, unknown> = {}) {
  if (!started) initAnalytics() // a page can fire before layout's effect runs
  if (!started) return
  try {
    posthog.capture(event, props)
  } catch {
    // Analytics must never break the page.
  }
}
