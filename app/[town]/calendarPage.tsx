// app/[town]/calendarPage.tsx
// Shared server code for /[town], /[town]/today and /[town]/this-weekend.
// Loads the events on the server so the first HTML has them (fast first
// view; search engines and AI tools can read it), then hands them to the
// interactive calendar (app/components/calendar/CalendarV2.tsx).
//
// Each page is cached by Vercel and rebuilt in the background at most every
// REVALIDATE seconds, so newly approved or synced events appear within ~10 min.

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import CalendarV2, { type View } from '../components/calendar/CalendarV2'
import { getActiveTowns, getAllPlaceSlugs, getCalendarEvents, getIncludes, getPlace } from '../lib/calendarData'
import { listOf } from '../components/calendar/display'
import { addDays, dayOfWeek, noonDate, todayPT } from '../lib/dates'

const SITE = 'https://www.townstir.com'

export type TownParams = { params: Promise<{ town: string }> }

/** Pre-build every town page at deploy; new towns are built on first visit. */
export async function townStaticParams() {
  return (await getAllPlaceSlugs()).map(town => ({ town }))
}

function weekendDates(today: string): [string, string] {
  const day = dayOfWeek(today)
  const sat = addDays(today, day === 0 ? -1 : (6 - day + 7) % 7)
  return [sat, addDays(sat, 1)]
}

const monthDay = (d: string) => noonDate(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
const weekdayMonthDay = (d: string) => noonDate(d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

const PATHS: Record<'all' | 'today' | 'weekend', string> = { all: '', today: '/today', weekend: '/this-weekend' }

export async function calendarMetadata(slug: string, view: 'all' | 'today' | 'weekend'): Promise<Metadata> {
  const place = await getPlace(slug)
  if (!place) return {}
  const today = todayPT()
  const [sat, sun] = weekendDates(today)
  const name = place.name

  let title: string
  let description: string
  if (view === 'today') {
    title = `Things to do in ${name} today, ${weekdayMonthDay(today)}`
    description = `Events happening in ${name} today: concerts, talks, classes, kids' activities, library events and more, from local organizations' own calendars.`
  } else if (view === 'weekend') {
    const range = sat.slice(0, 7) === sun.slice(0, 7)
      ? `${monthDay(sat)}–${noonDate(sun).getDate()}` : `${monthDay(sat)} – ${monthDay(sun)}`
    title = `Things to do in ${name} this weekend (${range})`
    description = `What's happening in ${name} this weekend: live music, family events, classes, markets and more, from local organizations' own calendars.`
  } else {
    title = `Things to do in ${name} — community events calendar`
    description = `Every upcoming event in ${name} in one place: concerts, talks, classes, kids' activities, library events and more, gathered from local organizations and updated daily.`
  }

  // Nearby places this town's calendar covers, so "Strawberry events" finds Mill Valley.
  const includes = place.isCounty ? [] : (await getIncludes()).get(name) || []
  if (includes.length) description += ` Includes ${listOf(includes)}.`

  const url = `${SITE}/${place.slug}${PATHS[view]}`
  return {
    title,   // the layout's template adds "| Townstir"
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: 'Townstir', type: 'website' },
    twitter: { card: 'summary', title, description },
  }
}

export async function CalendarPage({ slug, view }: { slug: string; view: View }) {
  const place = await getPlace(slug)
  if (!place) notFound()
  const [{ events, fetchedAt }, towns] = await Promise.all([getCalendarEvents(place), getActiveTowns()])
  return (
    <CalendarV2
      townSlug={place.slug}
      townName={place.name}
      isCounty={place.isCounty}
      events={events}
      towns={towns}
      renderedAt={fetchedAt}
      initialView={view}
    />
  )
}
