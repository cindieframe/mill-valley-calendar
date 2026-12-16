import { supabaseAdmin as supabase } from './supabaseAdmin'
import { decodeEntities } from './htmlText'

// Skip list (Dec 16, 2026): Townstir remembers, per source, the event titles it has
// rejected, so the same listing is dropped BEFORE any AI call next time — an AI-read
// page whose only change is new "Group Fitness" dates costs $0, and a feed's repeat
// classes skip the categorizing call. Works for every source and town; nothing to set up.
//
// What counts (derived from events, so there's no list to maintain):
//  - an automatic rejection (rejected_note starts "Auto-rejected": classes, club
//    meetings, board meetings, private rentals) — counts at once;
//  - a rejection by hand — counts once the same title was rejected twice from this
//    source (a single hand rejection may be a duplicate or a one-off).
// A title with any approved or pending copy from the source never counts, so
// re-approving an event takes it off the list.

const MIN_KEY = 6          // shorter titles ("Yoga") match too much page text to skip on
const LISTING_EXTRA = 160  // a page section is "just this listing" if it's at most this much longer

/** Title → comparison key: entities decoded, lower case, letters and digits only. */
export function titleKey(title: string): string {
  return decodeEntities(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export type SkipList = { has: (title: string) => boolean; keys: string[] }

export const EMPTY_SKIP: SkipList = { has: () => false, keys: [] }

export async function loadSkipTitles(sourceId: number | null): Promise<SkipList> {
  if (sourceId == null) return EMPTY_SKIP
  const rows: { title: string; status: string; rejected_note: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('event_sources')
      .select('events!inner(title, status, rejected_note)')
      .eq('source_id', sourceId)
      .order('event_id', { ascending: false })
      .range(from, from + 999)
    if (error) { console.warn('skip list:', error.message); return EMPTY_SKIP }
    for (const r of (data || []) as any[]) if (r.events) rows.push(r.events)
    if (!data || data.length < 1000 || rows.length >= 5000) break
  }

  const kept = new Set<string>()
  const auto = new Set<string>()
  const byHand = new Map<string, number>()
  for (const r of rows) {
    const key = titleKey(r.title)
    if (!key) continue
    if (r.status !== 'rejected') { kept.add(key); continue }
    if ((r.rejected_note || '').startsWith('Auto-rejected')) auto.add(key)
    else byHand.set(key, (byHand.get(key) || 0) + 1)
  }
  const skip = new Set<string>()
  for (const k of auto) if (!kept.has(k)) skip.add(k)
  for (const [k, n] of byHand) if (n >= 2 && !kept.has(k)) skip.add(k)
  return { has: (title: string) => skip.has(titleKey(title)), keys: [...skip] }
}

/**
 * A page section that is only a listing for a skipped title (title + date, time,
 * place). Sections holding more than that still go to the AI.
 */
export function isSkippedSection(text: string, keys: string[]): boolean {
  if (!keys.length) return false
  const t = ` ${titleKey(text)} `
  if (!keys.some(k => k.length >= MIN_KEY && t.includes(` ${k} `) && t.length - k.length <= LISTING_EXTRA)) return false
  // One listing has at most one date and one start time ("Dec 30, 9:00 AM – 10:00 AM").
  // More means another event shares the section — then it goes to the AI.
  return countMatches(text, DATE) <= 1 && startTimes(text) <= 1
}

const DATE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b/gi
const TIME = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\bnoon\b/gi

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) || []).length
}

/** Times that start something — an end time after "–" or "to" doesn't count. */
function startTimes(text: string): number {
  let n = 0
  for (const m of text.matchAll(TIME)) {
    const before = text.slice(Math.max(0, (m.index || 0) - 5), m.index)
    if (!/(?:[-–—]|\bto)\s*$/i.test(before)) n++
  }
  return n
}
