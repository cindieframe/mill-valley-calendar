import { isHolidayNameOnly } from './moderation'
import { NO_TIME_REASON, ALL_DAY_REASON } from './eventTimes'
import { supabaseAdmin as supabase } from './supabaseAdmin'

// Approval rules for imported events (Cindie, Dec 13, 2026):
//   - A Trusted source's new events are approved automatically…
//   - …unless a check holds them for review, with the reason shown in the queue:
//       meeting-like title · address in another town (moved there automatically)
//       · possible duplicate · no time · "All day" read by AI (often a guess)
//   - Untrusted sources (AI-read pages, aggregators like Patch) always wait.
// Server-only.

// Governance meetings Townstir doesn't list are auto-rejected (app/lib/moderation.ts).
// These phrases are close enough to hold for a look, never reject on their own —
// e.g. a "Public Hearing" may be worth listing; "Board Game Night" never matches.
const HOLD_PATTERNS: RegExp[] = [
  /\b(?:board|committee|commission|council|trustees|directors|subcommittee)\b[^.]*\bmeeting\b/i,
  /\bmeeting\b[^.]*\b(?:board|committee|commission|council)\b/i,
  /\bcity council\b/i,
  /\bplanning commission\b/i,
  /\bstudy session\b/i,
  /\bpublic hearing\b/i,
  /\b(?:regular|special) meeting\b/i,
  /\bagenda\b/i,
]

export function looksLikeMeeting(title: string): boolean {
  return HOLD_PATTERNS.some(p => p.test(title || ''))
}

export type TownEntry = { name: string; zips: string[] }

/**
 * A named community that isn't one of Townstir's towns (table `places`): either
 * counted as a town ("Muir Beach" → Mill Valley, "Greenbrae" → Larkspur) or on its
 * own (town null: "Stinson Beach", "Bolinas" — held as "Venue is in Stinson Beach").
 */
export type Place = { name: string; town: string | null }

/** Towns with their zip codes, plus the nearby-places list. Loaded once per import run. */
export type TownDirectory = TownEntry[] & { places?: Place[] }

export async function loadTownDirectory(): Promise<TownDirectory> {
  const [towns, places] = await Promise.all([
    supabase.from('towns').select('name, zip_codes'),
    supabase.from('places').select('name, town'),
  ])
  let directory: TownDirectory
  if (towns.error) {
    // zip_codes column not added yet → names only.
    const { data: names } = await supabase.from('towns').select('name')
    directory = (names || []).map((t: { name: string }) => ({ name: t.name, zips: [] }))
  } else {
    directory = (towns.data || []).map((t: { name: string; zip_codes: string[] | null }) => ({ name: t.name, zips: t.zip_codes || [] }))
  }
  // No places table yet → towns and zips only.
  directory.places = places.error ? [] : (places.data || []) as Place[]
  return directory
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Where an address is, read from the address/location only — never the title
 * ("Mill Valley Lumber Yard" holding an event in Larkspur would look like Mill Valley).
 * In order, for each text:
 *   1. one of Townstir's towns named with the state ("… Larkspur, CA");
 *   2. a nearby place ("… Muir Beach CA 94965", "Pelican Inn, Muir Beach") → its town,
 *      or the place alone when it belongs to no town;
 *   3. a zip code that belongs to exactly one town. Shared zips (94965 = Sausalito,
 *      Marin City and Muir Beach) only count when no place is named.
 */
export function locateAddress(directory: TownDirectory, ...texts: (string | null | undefined)[]): { town: string | null; place: string | null } {
  const towns = [...directory].sort((a, b) => b.name.length - a.name.length)   // "San Rafael" before shorter names
  const places = [...(directory.places || [])].sort((a, b) => b.name.length - a.name.length)
  for (const raw of texts) {
    const text = (raw || '').trim()
    if (!text) continue
    for (const t of towns) {
      if (new RegExp(`\\b${escapeRe(t.name)}\\b\\s*,?\\s*(?:CA|Calif\\.?|California)\\b`, 'i').test(text)) return { town: t.name, place: null }
    }
    for (const p of places) {
      if (new RegExp(`\\b${escapeRe(p.name)}\\b\\s*(?:,?\\s*(?:CA|Calif\\.?|California|9\\d{4})\\b|$)`, 'i').test(text)) return { town: p.town, place: p.name }
    }
    const zip = text.match(/\b(9\d{4})(?:-\d{4})?\b/)?.[1]
    if (zip) {
      const owners = directory.filter(t => t.zips.includes(zip))
      if (owners.length === 1) return { town: owners[0].name, place: null }
    }
  }
  return { town: null, place: null }
}

/** The town an address is in, when it names (or its place or zip points to) one of Townstir's towns. */
export function townFromAddress(directory: TownDirectory, ...texts: (string | null | undefined)[]): string | null {
  return locateAddress(directory, ...texts).town
}

export type Decision = { status: 'approved' | 'pending'; town: string; review_reason: string | null }

/** Status, town and (if held) the reason, for a NEW imported event. */
export function decideNewEvent(p: {
  trusted: boolean
  title: string
  time: string | null | undefined
  address?: string | null
  location?: string | null
  city?: string | null               // town the AI read for the venue, if any
  lookedUp?: string | null           // address Google gave for a venue named without a town (venueLookup.ts)
  town: string                       // the source's town
  directory: TownDirectory
  possibleDuplicateOf?: { id: number; title: string } | null
  /** Read by AI from a page: its "All day" is often a guess, so it's held (app/lib/eventTimes.ts fills real times). */
  allDayFromAi?: boolean
}): Decision {
  const reasons: string[] = []
  let town = p.town

  const city = (p.city || '').trim()
  const where = locateAddress(p.directory, p.address, p.location, city ? `${city}, CA` : null, p.lookedUp)
  if (where.town && where.town !== p.town) {
    town = where.town
    reasons.push(`Moved from ${p.town}: ${p.lookedUp && !locateAddress(p.directory, p.address, p.location, city ? `${city}, CA` : null).town ? 'venue is' : 'address says'} ${where.place ? `${where.place} (${where.town})` : where.town}`)
  } else if (!where.town && where.place) {
    // A place that belongs to no town (Stinson Beach, Bolinas): keep it here, let a person decide.
    reasons.push(`Venue is in ${where.place}`)
  } else if (!where.town && city && city.toLowerCase() !== p.town.toLowerCase()) {
    // A town we don't cover (e.g. San Francisco): keep it here but let a person decide.
    reasons.push(`Venue is in ${city}`)
  }
  if (looksLikeMeeting(p.title)) reasons.push('Looks like a meeting')
  if (isHolidayNameOnly(p.title)) reasons.push('Title is only a holiday name — is it an event?')
  if (p.possibleDuplicateOf) reasons.push(`Possible duplicate of #${p.possibleDuplicateOf.id} "${p.possibleDuplicateOf.title}"`)
  if (!(p.time || '').trim()) reasons.push(NO_TIME_REASON)
  else if (p.allDayFromAi && /^all day$/i.test((p.time || '').trim())) reasons.push(ALL_DAY_REASON)

  const review_reason = reasons.length ? reasons.join(' · ') : null
  return { status: p.trusted && !review_reason ? 'approved' : 'pending', town, review_reason }
}

/** Whether a source is Trusted (false if unknown or the column isn't there yet). */
export async function isSourceTrusted(sourceId: number | null): Promise<boolean> {
  if (sourceId == null) return false
  const { data, error } = await supabase.from('sources').select('trusted').eq('id', sourceId).maybeSingle()
  if (error) return false
  return data?.trusted === true
}
