// Where an event is: venue name vs. street address. Shared by every importer
// (feeds, WordPress, Revize, AI reading, Sweetwater, CSV), the one-time cleanup
// (Admin → Tools) and the duplicate checks. Pure functions — safe in the browser.
//
// Feeds often pack everything into one field:
//   "Northgate Library, 5800 Northgate Drive, Ste. 083 , San Rafael, CA, 94903, United States"
//     → location "Northgate Library", address "5800 Northgate Drive, Ste. 083, San Rafael, CA 94903"
//   "Community Center > Cascade Room -180 Camino Alto Mill Valley CA 94941"
//     → location "Community Center · Cascade Room", address "180 Camino Alto Mill Valley CA 94941"
//   "Robin Sweeny Park Playground 420 Litho St. Sausalito 94965"
//     → location "Robin Sweeny Park Playground", address "420 Litho St. Sausalito 94965"
//   "10 Pacific Way Muir Beach CA 94965" (no venue name) → location "", address as given.

const COUNTRY = /,?\s*(?:United States(?: of America)?|USA|U\.S\.A\.)\s*$/i
const ZIP_OR_STATE = /\b(?:CA|Calif\.?|California)\b|\b9\d{4}\b/
const STREET_START = /^\d{1,6}[A-Za-z]?\s+\S/                       // "180 Camino Alto", "5800 Northgate"
const STREET_WORDS = /\b(?:st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|way|ln|lane|ct|court|pl|place|hwy|highway|pkwy|parkway|ter|terrace|cir|circle|sq|square|plaza)\b\.?/i

/** "5800 Northgate Drive, Ste. 083 , San Rafael, CA, 94903, United States" → "5800 Northgate Drive, Ste. 083, San Rafael, CA 94903" */
export function tidyAddress(s: string | null | undefined): string {
  return (s || '')
    .replace(/\s+/g, ' ')
    .replace(COUNTRY, '')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,+/g, ',')
    .replace(/\b(CA|California),\s*(9\d{4})\b/g, '$1 $2')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim()
}

function looksLikeStreet(s: string): boolean {
  return STREET_START.test(s.trim())
}

function looksLikeAddress(s: string): boolean {
  return ZIP_OR_STATE.test(s) || looksLikeStreet(s) || STREET_WORDS.test(s)
}

/**
 * Venue name and street address from what a source gave. Never invents anything:
 * text that isn't clearly an address stays in the location.
 */
export function splitVenue(location: string | null | undefined, address?: string | null): { location: string; address: string } {
  const loc = tidyAddress(location)
  const addr = tidyAddress(address)

  // A separate address was given: keep it; trim a copy of it off the location.
  if (addr && addr !== loc) {
    const venue = loc && loc.toLowerCase().includes(addr.toLowerCase().slice(0, 12))
      ? splitVenue(loc).location
      : loc
    return { location: venue, address: addr }
  }
  if (!loc) return { location: '', address: '' }

  // Just an address, no venue name.
  if (looksLikeStreet(loc)) return { location: '', address: loc }

  // "Venue -180 Street …" / "Venue - 180 Street …"
  const dash = loc.match(/^(.+?)\s+[-–—]\s*(\d{1,6}[A-Za-z]?\s+.+)$/)
  if (dash && looksLikeAddress(dash[2])) return { location: venueName(dash[1]), address: tidyAddress(dash[2]) }

  // "Venue, 5800 Street, Town, CA 94903"
  const comma = loc.indexOf(',')
  if (comma > 0) {
    const head = loc.slice(0, comma).trim()
    const rest = loc.slice(comma + 1).trim()
    if (rest && looksLikeAddress(rest) && !looksLikeStreet(head)) return { location: venueName(head), address: tidyAddress(rest) }
    return { location: loc, address: '' }
  }

  // "Robin Sweeny Park Playground 420 Litho St. Sausalito 94965" (no comma): split at the
  // street number, only when what follows ends like an address (zip or state).
  const run = loc.match(/^(.*?[A-Za-z].*?)\s+(\d{1,6}[A-Za-z]?\s+[A-Z].*)$/)
  if (run && ZIP_OR_STATE.test(run[2]) && (STREET_WORDS.test(run[2]) || /\b9\d{4}\b/.test(run[2]))) {
    return { location: venueName(run[1]), address: tidyAddress(run[2]) }
  }
  return { location: loc, address: '' }
}

/** "Community Center > Cascade Room" → "Community Center · Cascade Room" */
function venueName(s: string): string {
  return s.replace(/\s*>\s*/g, ' · ').replace(/\s+/g, ' ').trim()
}

// ── Same place? ──────────────────────────────────────────────────────────────

const GENERIC_PLACE = new Set(['the', 'at', 'of', 'and', 'room', 'hall', 'center', 'centre', 'park', 'library', 'community',
  'main', 'building', 'online', 'zoom', 'ca', 'california', 'street', 'st', 'ave', 'avenue', 'road', 'rd', 'drive', 'dr', 'way'])

function streetKey(s: string): string | null {
  const m = s.match(/\b(\d{1,6})[A-Za-z]?\s+([A-Za-z]{3,})/)
  return m ? `${m[1]} ${m[2].toLowerCase()}` : null
}

function nameWords(s: string): Set<string> {
  return new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !GENERIC_PLACE.has(w) && !/^\d+$/.test(w)))
}

/**
 * True only when both events say where they are and the places clearly differ:
 * different street addresses ("625 Redwood" vs "10 Pacific"), or venue names with
 * no word in common. Unknown or vaguely written places never count as different.
 */
export function differentPlaces(
  a: { location?: string | null; address?: string | null },
  b: { location?: string | null; address?: string | null },
): boolean {
  const aText = `${a.location || ''} ${a.address || ''}`.trim()
  const bText = `${b.location || ''} ${b.address || ''}`.trim()
  if (!aText || !bText) return false
  const aStreet = streetKey(aText), bStreet = streetKey(bText)
  if (aStreet && bStreet) return aStreet !== bStreet
  const aWords = nameWords(a.location || ''), bWords = nameWords(b.location || '')
  if (!aWords.size || !bWords.size) return false
  for (const w of aWords) if (bWords.has(w)) return false
  return true
}
