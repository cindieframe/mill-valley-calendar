import { supabaseAdmin as supabase } from './supabaseAdmin'

// Approval rules for imported events (Cindie, Dec 13, 2026):
//   - A Trusted source's new events are approved automatically…
//   - …unless a check holds them for review, with the reason shown in the queue:
//       meeting-like title · address in another town (moved there automatically)
//       · possible duplicate · no time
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

/** Every town with its zip codes (towns.zip_codes). Loaded once per import run. */
export async function loadTownDirectory(): Promise<TownEntry[]> {
  const { data, error } = await supabase.from('towns').select('name, zip_codes')
  if (error) {
    // zip_codes column not added yet → names only.
    const { data: names } = await supabase.from('towns').select('name')
    return (names || []).map((t: { name: string }) => ({ name: t.name, zips: [] }))
  }
  return (data || []).map((t: { name: string; zip_codes: string[] | null }) => ({ name: t.name, zips: t.zip_codes || [] }))
}

/**
 * The town an address is in, when it names one of Townstir's towns:
 * "… Larkspur, CA" / "Larkspur, California", or a town's zip code.
 * Only the address/location is read — never the title ("Mill Valley Lumber Yard"
 * holding an event in Larkspur would otherwise look like Mill Valley).
 */
export function townFromAddress(directory: TownEntry[], ...texts: (string | null | undefined)[]): string | null {
  for (const raw of texts) {
    const text = (raw || '').trim()
    if (!text) continue
    // Longest names first, so "San Rafael" wins over a shorter name inside it.
    for (const t of [...directory].sort((a, b) => b.name.length - a.name.length)) {
      const name = t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`\\b${name}\\b\\s*,?\\s*(?:CA|Calif\\.?|California)\\b`, 'i').test(text)) return t.name
    }
    const zip = text.match(/\b(9\d{4})(?:-\d{4})?\b/)?.[1]
    if (zip) {
      const byZip = directory.find(t => t.zips.includes(zip))
      if (byZip) return byZip.name
    }
  }
  return null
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
  town: string                       // the source's town
  directory: TownEntry[]
  possibleDuplicateOf?: { id: number; title: string } | null
}): Decision {
  const reasons: string[] = []
  let town = p.town

  const city = (p.city || '').trim()
  const addressTown = townFromAddress(p.directory, p.address, p.location, city ? `${city}, CA` : null)
  if (addressTown && addressTown !== p.town) {
    town = addressTown
    reasons.push(`Moved from ${p.town}: address says ${addressTown}`)
  } else if (!addressTown && city && city.toLowerCase() !== p.town.toLowerCase()) {
    // A town we don't cover (e.g. San Francisco): keep it here but let a person decide.
    reasons.push(`Venue is in ${city}`)
  }
  if (looksLikeMeeting(p.title)) reasons.push('Looks like a meeting')
  if (p.possibleDuplicateOf) reasons.push(`Possible duplicate of #${p.possibleDuplicateOf.id} "${p.possibleDuplicateOf.title}"`)
  if (!(p.time || '').trim()) reasons.push('No time')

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
