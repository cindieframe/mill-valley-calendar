import { supabaseAdmin as supabase } from './supabaseAdmin'
import { locateAddress, type TownDirectory } from './approval'

// Venue lookup (Dec 17, 2026). Some sources give only a venue name — One Tam lists
// "Hal Brown Park at Creekside" with no street, town or zip — so Townstir couldn't
// tell which town the event is in and left it in the source's town. For those, look
// the venue up once with Google Places (the key Discover uses), keep the answer in
// `venue_lookups`, and file the event by the address Google gives. Works for every
// source and town. Costs nothing within Google's free monthly allowance: each venue
// is looked up once, ever, and at most LOOKUPS_PER_RUN new ones per import run.

const LOOKUPS_PER_RUN = 25
const NOT_A_PLACE = /^(online|virtual|zoom|tba|tbd|various|multiple locations?|see (description|website)|your home|anywhere)\b/i

let lookupsThisRun = 0
/** Call at the start of each import run (feeds, page reads). */
export function resetVenueLookups() { lookupsThisRun = 0 }

const keyOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * The street address of a venue that names no town, place or zip of its own;
 * null when the event can already be placed, isn't a place, or Google doesn't know it.
 */
export async function findVenueAddress(directory: TownDirectory, ev: { address?: string | null; location?: string | null; city?: string | null }): Promise<string | null> {
  const found = locateAddress(directory, ev.address, ev.location, ev.city ? `${ev.city}, CA` : null)
  if (found.town || found.place) return null
  if ((ev.city || '').trim()) return null                     // a named town we don't cover — nothing to look up
  if (/\b9\d{4}\b/.test(`${ev.address || ''} ${ev.location || ''}`)) return null   // has a zip; locateAddress already decided
  const query = (ev.location || ev.address || '').trim()
  if (query.length < 4 || NOT_A_PLACE.test(query)) return null
  const key = keyOf(query)

  const { data: cached, error: cacheErr } = await supabase.from('venue_lookups').select('address').eq('query_key', key).maybeSingle()
  if (cacheErr) return null                                   // table not created yet (SQL not run) — skip quietly
  if (cached) return cached.address

  const apiKey = process.env.GOOGLE_PLACES_API_KEY
  if (!apiKey || lookupsThisRun >= LOOKUPS_PER_RUN) return null
  lookupsThisRun++
  let address: string | null = null
  try {
    const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(`${query}, Marin County, CA`)}&key=${apiKey}`
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
    const data = await res.json()
    if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      console.warn('Venue lookup refused:', data.status, data.error_message || '')
      return null                                             // refusal or quota: try again another time
    }
    const first = (data.results || [])[0]
    const formatted: string | undefined = first?.formatted_address
    // Only California answers count (a same-named place elsewhere is no help).
    if (formatted && /\bCA\b|California/.test(formatted)) address = formatted.replace(/,?\s*(USA|United States)$/i, '')
  } catch (err) {
    console.warn('Venue lookup failed:', query, err)
    return null
  }
  await supabase.from('venue_lookups').upsert({ query_key: key, query, address, looked_up_at: new Date().toISOString() })
  return address
}
