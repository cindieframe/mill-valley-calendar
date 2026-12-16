// Title and time comparison shared by the importers (app/lib/eventMatch.ts) and
// the Moderation Queue's duplicate notes. Pure functions — safe in the browser.
import { differentPlaces } from './eventPlace'

const CANCEL_ANYWHERE = /\b(?:cancell?ed|canceled|postponed)\b/i
const MONTHS = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/g
const FILLER = new Set(['the', 'and', 'a', 'an', 'of', 'at', 'in', 'on', 'with', 'for', 'series', 'presents', 'live', 'edition', 'event', 'night'])

/** Words that identify an event, ignoring years, months, "series", punctuation. */
export function titleWords(title: string): Set<string> {
  const t = (title || '')
    .toLowerCase()
    .replace(CANCEL_ANYWHERE, ' ')
    .replace(/\b(?:19|20)\d{2}(?:\s*[-–/]\s*\d{2,4})?\b/g, ' ')   // 2026, 2026-27
    .replace(MONTHS, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
  return new Set(t.split(/\s+/).filter(w => w.length > 1 && !FILLER.has(w)))
}

/** 0–1: share of identifying words in common (of the shorter title). */
export function titleSimilarity(a: string, b: string): number {
  const A = titleWords(a), B = titleWords(b)
  if (!A.size || !B.size) return 0
  let common = 0
  A.forEach(w => { if (B.has(w)) common++ })
  return common / Math.min(A.size, B.size)
}

export function sameTitle(a: string, b: string): boolean {
  const A = [...titleWords(a)].sort().join(' '), B = [...titleWords(b)].sort().join(' ')
  return A.length > 0 && A === B
}

export function sameTime(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (t: string | null | undefined) => (t || '').toLowerCase().replace(/\s+/g, '').replace(/^0/, '')
  return !!n(a) && n(a) === n(b)
}


type Comparable = { title: string; time?: string | null; location?: string | null; address?: string | null }

/**
 * Same event? Same date assumed. Different times are never the same event, and
 * neither are events at clearly different places ("New Year's Day Brunch" at Piatti
 * vs. at the Pelican Inn).
 */
export function looksLikeSameEvent(a: Comparable, b: Comparable, threshold = 0.6): boolean {
  if (a.time && b.time && !sameTime(a.time, b.time)) return false
  if (differentPlaces(a, b)) return false
  return titleSimilarity(a.title, b.title) >= threshold
}
