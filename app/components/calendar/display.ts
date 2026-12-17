// app/components/calendar/display.ts
// Small display helpers for the "town bulletin" calendar. Pure functions,
// no React, so they can be unit-tested and reused (event page, emails).

import { EVENT_CATEGORIES, LIVE_MUSIC } from '../../lib/tokens'
import { getEventTiming } from '../../lib/calendar'
import { addDays, noonDate } from '../../lib/dates'

export type CalEvent = {
  id: number | string
  title: string
  date: string               // YYYY-MM-DD (Pacific)
  time?: string | null
  end_time?: string | null
  location?: string | null
  address?: string | null
  organization?: string | null
  description?: string | null
  cost?: string | null
  website?: string | null
  meeting_link?: string | null
  town?: string | null
  tags?: string | null       // comma list, e.g. "free,music"
  cancelled_at?: string | null   // cancelled by the organizer: still listed, labelled, not counted
  cats: string[]             // from events.category (app/events.ts shapeEvents)
  repeat?: string | null     // "Every Fri": this event comes back on this weekday (markRepeats)
  oneTime?: boolean          // the only listing of this event: gold diamond (markRepeats)
}

// ── Weekly vs one-time (Cindie, Dec 17) ──────────────────────────────────────
// Counted from the upcoming events themselves, so it works for every town and
// source with nothing to tag. Same event = same organization + same title words.
//   repeat:  3+ dates on the same weekday → "Every Fri" on those rows (a Tue/Thu
//            program shows "Every Tue" and "Every Thu").
//   oneTime: listed exactly once → gold diamond before the title.
// Two or a few dates on different days (a weekend festival, a two-night show) get neither.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const sameEventKey = (ev: CalEvent) =>
  `${(ev.organization || '').toLowerCase().trim()}|${ev.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`
const weekdayOf = (date: string) => new Date(`${date}T12:00:00`).getDay()

export function markRepeats(events: CalEvent[]): CalEvent[] {
  const dates = new Map<string, Set<string>>()
  for (const ev of events) {
    const key = sameEventKey(ev)
    const set = dates.get(key) || new Set<string>()
    set.add(ev.date)
    dates.set(key, set)
  }
  return events.map(ev => {
    const all = dates.get(sameEventKey(ev))!
    const day = weekdayOf(ev.date)
    const sameDay = [...all].filter(d => weekdayOf(d) === day).length
    return {
      ...ev,
      repeat: sameDay >= 3 ? `Every ${WEEKDAYS[day]}` : null,
      oneTime: all.size === 1 && !ev.cancelled_at,
    }
  })
}

export function tagList(ev: CalEvent): string[] {
  return (ev.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean)
}
export const isFree = (ev: CalEvent) => tagList(ev).includes('free')
// Made for kids, teens or families with children (the "family" tag — see
// TAG_GUIDE in app/lib/categorize.ts). All-ages community events don't carry it.
export const isForKids = (ev: CalEvent) => tagList(ev).includes('family')
export const hasMusic = (ev: CalEvent) => tagList(ev).includes('music')
export const needsSignup = (ev: CalEvent) => tagList(ev).includes('reg')

// Old rows may still say 'youth'; kids' events are 'family' now.
export const normalizeCat = (key: string) => (key === 'youth' ? 'family' : key)

const CAT_BY_KEY = Object.fromEntries(EVENT_CATEGORIES.map(c => [c.key, c]))

/** Up to two labels for the event's right column. Live music first, replacing Arts. */
export function eventLabels(ev: CalEvent): { label: string; color: string }[] {
  const out: { label: string; color: string }[] = []
  const music = hasMusic(ev)
  if (music) out.push({ label: LIVE_MUSIC.label, color: LIVE_MUSIC.color })
  for (const raw of ev.cats) {
    const key = normalizeCat(raw)
    if (music && key === 'arts') continue
    const c = CAT_BY_KEY[key]
    if (c && !out.some(o => o.label === c.label)) out.push({ label: c.label, color: c.color })
  }
  return out.slice(0, 2)
}

/** True when a timed event today has already finished (all-day events never are). */
export function hasEnded(ev: CalEvent, today: string, now: Date = new Date()): boolean {
  if (ev.date !== today) return false
  try {
    const t = getEventTiming(ev)
    return !t.allDay && t.end.getTime() < now.getTime()
  } catch {
    return false
  }
}

const longDay = (date: string) =>
  noonDate(date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

/** "Today · Tuesday, December 8", "Tomorrow · …", or "Thursday, December 10". */
export function dayHeading(date: string, today: string): string {
  if (date === today) return `Today · ${longDay(date)}`
  if (date === addDays(today, 1)) return `Tomorrow · ${longDay(date)}`
  return longDay(date)
}

/** "Tue Dec 8" (shown in capitals by CSS). */
export function shortDay(date: string): string {
  return noonDate(date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')
}

/** "Dec 9" or "Dec 9 – 12" / "Dec 30 – Jan 2". */
export function rangeLabel(from: string, to: string | null): string {
  const f = noonDate(from)
  const fm = f.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (!to || to === from) return fm
  const t = noonDate(to)
  const sameMonth = f.getMonth() === t.getMonth()
  return `${fm} – ${sameMonth ? t.getDate() : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
}

export const timeLabel = (ev: CalEvent) => (ev.time && ev.time.trim()) || 'All day'

/** "Saturday, December 12 · 9:00 AM – 12:00 PM" */
export function whenLong(ev: CalEvent): string {
  const t = ev.time ? (ev.end_time ? `${ev.time} – ${ev.end_time}` : ev.time) : 'All day'
  return `${longDay(ev.date)} · ${t}`
}

export function daysAhead(date: string, today: string): number {
  return Math.round((noonDate(date).getTime() - noonDate(today).getTime()) / 86400000)
}

/** Imported titles are sometimes ALL CAPS; show them in normal capitalization. */
export function tidyTitle(title: string): string {
  const letters = title.replace(/[^A-Za-z]/g, '')
  if (letters.length < 4 || letters !== letters.toUpperCase()) return title
  const small = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])
  return title.toLowerCase().replace(/\b([a-z])([a-z']*)/g, (w, first: string, rest: string, offset: number) =>
    offset > 0 && small.has(w) ? w : first.toUpperCase() + rest)
}

/** Plain text for the list: no HTML tags, collapsed spaces. */
export function plainText(s: string | null | undefined): string {
  return (s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

/** Description text for the list and details: plain text without a leading bullet. */
export function cleanDesc(s: string | null | undefined): string {
  return plainText(s).replace(/^[•·*–-]\s*/, '')
}

/** Drop a trailing ", United States" / ", USA" from an address. */
export function cleanAddress(s: string | null | undefined): string {
  return (s || '').replace(/,?\s*(United States( of America)?|USA)\.?\s*$/i, '').replace(/\s+,/g, ',').trim()
}

const sameName = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, '') === b.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The place as shown in the list row: just its name (the part before the first
 * comma), and nothing when it only repeats the organization. The full address
 * stays in the opened details and the Directions link.
 */
export function shortPlace(ev: CalEvent): string {
  const name = (ev.location || '').split(',')[0].trim()
  // No venue name, just an address: show the place it names when that isn't this
  // town ("10 Pacific Way Muir Beach CA 94965" on Mill Valley's calendar → "Muir Beach").
  if (!name) return placeFromAddress(ev.address, ev.town)
  if (ev.organization && sameName(name, ev.organization)) return ''
  return name
}

const STREET_WORD = /^(st|street|ave|avenue|blvd|rd|road|dr|drive|way|ln|lane|ct|court|pl|hwy|highway|pkwy|ter|cir)\.?$/i

/** The community an address names before ", CA" — "" when it's the event's own town. */
function placeFromAddress(address: string | null | undefined, town: string | null | undefined): string {
  const before = (address || '').split(/,?\s+(?:CA|California)\b/i)[0]
  if (!before || before === address) return ''
  const words = before.split(/[\s,]+/).filter(Boolean)
  const out: string[] = []
  for (let i = words.length - 1; i >= 0 && out.length < 3; i--) {
    const w = words[i]
    if (!/^[A-Z][a-z]/.test(w) || STREET_WORD.test(w) || /\d/.test(w)) break
    out.unshift(w)
  }
  const place = out.join(' ')
  if (!place) return ''
  return town && sameName(place, town.replace(/-/g, ' ')) ? '' : place
}

export function mapsUrl(ev: CalEvent): string | null {
  const place = ev.address || ev.location
  if (!place) return null
  const town = ev.town && !/marin/i.test(ev.town) ? `, ${ev.town.replace(/-/g, ' ')}, CA` : ''
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place + town)}`
}

export function townLabel(town: string | null | undefined): string {
  if (!town) return ''
  return town.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

/** "A", "A and B", "A, B and C" */
export function listOf(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
