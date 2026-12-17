// app/lib/calendarData.ts
// Server-side data for the town calendar pages (/[town], /[town]/today,
// /[town]/this-weekend). These pages are rendered on the server and cached by
// Vercel (see `revalidate` in each page), so visitors and crawlers get the
// events in the first HTML instead of waiting for the browser to fetch them.
//
// Uses the public anon key: RLS only lets it read approved events.
// Errors are thrown on purpose: when a cached page is being refreshed and
// Supabase fails, Next keeps serving the last good page instead of caching
// an empty calendar.

import { createClient } from '@supabase/supabase-js'
import { markRepeats } from '../components/calendar/display'
import { shapeEvents } from '../events'
import { todayPT } from './dates'
import type { CalEvent } from '../components/calendar/display'
import type { FeaturedCandidate } from './featured'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

/** Only the columns the calendar shows or filters on — keeps the page small. */
const CAL_COLUMNS = 'id, title, date, time, end_time, location, address, organization, description, cost, website, town, tags, category, cancelled_at'

/** Supabase returns at most 1000 rows per request; page through larger results. */
const PAGE = 1000

export type Town = { slug: string; name: string; county?: string | null; includes?: string[] }   // includes: nearby places shown with this town (table places)
export type CalendarPlace = { slug: string; name: string; isCounty: boolean; towns: Town[] }

/** County-wide pages. Only Marin so far (keep in sync with TownMenu COUNTY_PAGES). */
const COUNTIES: Record<string, { name: string; county: string }> = {
  marin: { name: 'Marin County', county: 'Marin' },
}

/** Active towns for the "Change town" menu. */
export async function getActiveTowns(): Promise<Town[]> {
  const [{ data, error }, includes] = await Promise.all([
    supabase.from('towns').select('slug, name, county').eq('active', true).order('name'),
    getIncludes(),
  ])
  if (error) throw new Error(`towns: ${error.message}`)
  return ((data || []) as Town[]).map(t => ({ ...t, includes: includes.get(t.name) || [] }))
}

/**
 * Nearby places shown with each town ("Mill Valley" → Tam Valley, Homestead Valley,
 * Strawberry, Almonte, Muir Beach) — table places, migration 2026-12-15. Empty if the
 * table isn't there yet; never breaks the calendar.
 */
export async function getIncludes(): Promise<Map<string, string[]>> {
  const { data, error } = await supabase.from('places').select('name, town').not('town', 'is', null).order('name')
  const out = new Map<string, string[]>()
  if (error) return out
  for (const p of (data || []) as { name: string; town: string }[]) {
    // "Tam Valley" and "Tamalpais Valley" are one place written two ways: show the short one.
    if (p.name === 'Tamalpais Valley') continue
    if (p.name === 'Point Reyes') continue
    out.set(p.town, [...(out.get(p.town) || []), p.name])
  }
  return out
}


/**
 * The town (or county) a calendar URL is for, or null if there is no such
 * place. Inactive towns still have a page (they're just not in the menu),
 * matching how the calendar has always behaved for hidden towns.
 */
export async function getPlace(slug: string): Promise<CalendarPlace | null> {
  const key = slug.toLowerCase()
  const county = COUNTIES[key]
  if (county) {
    const { data, error } = await supabase.from('towns').select('slug, name, county').eq('county', county.county)
    if (error) throw new Error(`county towns: ${error.message}`)
    return { slug: key, name: county.name, isCounty: true, towns: (data || []) as Town[] }
  }
  const { data, error } = await supabase.from('towns').select('slug, name, county').eq('slug', key).maybeSingle()
  if (error) throw new Error(`town: ${error.message}`)
  if (!data) return null
  return { slug: key, name: data.name, isCounty: false, towns: [data as Town] }
}

const townNames = (place: CalendarPlace) => [...new Set(place.towns.map(t => t.name).filter(Boolean))]

/**
 * Run a Supabase query, retrying once after a short pause if it errors (e.g.
 * a statement timeout while many pages are built at once during a deploy).
 */
async function withRetry<T extends { error: unknown }>(run: () => PromiseLike<T>): Promise<T> {
  const first = await run()
  if (!first.error) return first
  await new Promise(r => setTimeout(r, 800))
  return run()
}

/** Every slug that has a calendar page — pre-built at deploy time. */
export async function getAllPlaceSlugs(): Promise<string[]> {
  const { data, error } = await supabase.from('towns').select('slug')
  if (error) throw new Error(`town slugs: ${error.message}`)
  return [...Object.keys(COUNTIES), ...(data || []).map(t => t.slug as string).filter(Boolean)]
}

/**
 * Approved events from today (Pacific) on, for one town or every town in a
 * county. The enforce_town trigger stores every event's town as the exact
 * name from the towns table, so an exact match is enough — and, unlike the
 * old case-insensitive match, it can use the events_calendar_idx index
 * (supabase/migrations/2026-12-11_calendar_index.sql). fetchedAt = when loaded.
 */
export async function getCalendarEvents(place: CalendarPlace): Promise<{ events: CalEvent[]; fetchedAt: number }> {
  const fetchedAt = Date.now()
  const names = townNames(place)
  if (!names.length) return { events: [], fetchedAt }
  const today = todayPT(new Date(fetchedAt))
  const rows: CalEvent[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await withRetry(() => supabase
      .from('events')
      .select(CAL_COLUMNS)
      .eq('status', 'approved')
      .in('town', names)
      .gte('date', today)
      .order('date', { ascending: true })
      .order('id', { ascending: true })   // stable order so pages don't overlap
      .range(from, from + PAGE - 1))
    if (error) throw new Error(`events: ${error.message}`)
    rows.push(...((data || []) as unknown as CalEvent[]))
    if (!data || data.length < PAGE) break
  }
  // Copies still waiting for approval count when deciding what repeats (Lego Saturdays).
  const waiting: { title: string; date: string; town: string | null }[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('events').select('title, date, town')
      .eq('status', 'pending').in('town', names).gte('date', today)
      .order('id', { ascending: true }).range(from, from + PAGE - 1)
    if (error) break            // labels only — never fail the page for this
    waiting.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return { events: markRepeats(shapeEvents(rows), waiting), fetchedAt }
}

/** The next 40 events for the homepage's featured cards (see app/lib/featured.ts). */
export async function getFeaturedCandidates(place: CalendarPlace): Promise<FeaturedCandidate[]> {
  const names = townNames(place)
  if (!names.length) return []
  const { data, error } = await withRetry(() => supabase
    .from('events')
    .select('id, title, date, time, organization, category, image_url')
    .eq('status', 'approved')
    .is('cancelled_at', null)          // never feature a cancelled event
    .in('town', names)
    .gte('date', todayPT())
    .order('date', { ascending: true })
    .limit(40))
  if (error) throw new Error(`featured: ${error.message}`)
  return (data || []) as FeaturedCandidate[]
}
