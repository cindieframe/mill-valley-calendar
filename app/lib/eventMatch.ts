import { supabaseAdmin as supabase } from './supabaseAdmin'
import { titleSimilarity, sameTitle, sameTime, looksLikeSameEvent } from './titleMatch'
import { differentPlaces } from './eventPlace'
export { titleWords, titleSimilarity } from './titleMatch'

// Shared by every importer (iCal / Squarespace feeds, AI page reading, email):
//   - which `sources` row an import belongs to (creating it if an old screen
//     added the source before the Sources page existed)
//   - whether an incoming event is one Townstir already has (same source id,
//     same source + similar title, or another source's identical listing)
//   - recording every source that lists an event (`event_sources`) with what the
//     source said (`snapshot`), so a later sync only updates fields nobody edited
//   - cancellations ("Canceled: …" titles, iCal STATUS:CANCELLED, AI flag)
// Server-only.

export type SourceMethod = 'ical' | 'tribe' | 'squarespace' | 'jsonld' | 'revize' | 'bibliocommons' | 'ai_page' | 'email' | 'manual_annual'

/** Sources read from published event data without AI (app/lib/structuredEvents.ts). */
export const STRUCTURED_METHODS: readonly string[] = ['tribe', 'jsonld', 'revize', 'bibliocommons']

export type Snapshot = {
  title: string
  date: string
  time: string | null
  end_time: string | null
  description: string | null
}

export type ExistingEvent = {
  id: number
  title: string
  date: string
  time: string | null
  end_time: string | null
  description: string | null
  status: string
  cancelled_at: string | null
  ical_uid: string | null
  feed_id: number | null
  status_before_removal: string | null
  location?: string | null        // where — two events at clearly different places are never the same
  address?: string | null
  snapshot: Snapshot | null       // what THIS source said last time (null = not linked yet)
  matchedBy: 'source id' | 'same source' | 'other source'
}

const EVENT_FIELDS = 'id, title, date, time, end_time, description, status, cancelled_at, ical_uid, feed_id, status_before_removal, location, address'

// ── Sources ──────────────────────────────────────────────────────────────────

/** The `sources` row for an import; created when missing. null if the table isn't there yet. */
export async function ensureSource(p: {
  town: string
  organization: string
  method: SourceMethod
  urls?: string[]
  legacyFeedId?: number | null
  isAggregator?: boolean
}): Promise<number | null> {
  if (p.legacyFeedId != null) {
    const { data } = await supabase.from('sources').select('id').eq('legacy_feed_id', p.legacyFeedId).maybeSingle()
    if (data) return data.id
  }
  const { data: found, error } = await supabase
    .from('sources')
    .select('id')
    .eq('town', p.town)
    .ilike('organization', escapeLikeValue(p.organization))
    .eq('method', p.method)
    .limit(1)
    .maybeSingle()
  if (error) {
    // Part 1 SQL not run: imports keep working the old way.
    console.warn('sources lookup skipped:', error.message)
    return null
  }
  if (found) {
    if (p.legacyFeedId != null) await supabase.from('sources').update({ legacy_feed_id: p.legacyFeedId }).eq('id', found.id)
    return found.id
  }
  const { data: created, error: insertError } = await supabase
    .from('sources')
    .insert([{
      town: p.town,
      organization: p.organization,
      method: p.method,
      urls: p.urls || [],
      legacy_feed_id: p.legacyFeedId ?? null,
      is_aggregator: p.isAggregator === true,
      check_every_days: /^patch\b/i.test(p.organization) ? 7 : 1,
    }])
    .select('id')
    .single()
  if (insertError) {
    console.error('sources insert failed:', insertError.message)
    return null
  }
  return created.id
}

/** After an import run: when it was checked, and when it last brought something new. */
export async function markSourceChecked(sourceId: number | null, p: { newEvents: number; error?: string | null }) {
  if (sourceId == null) return
  const now = new Date().toISOString()
  const update: Record<string, unknown> = { last_checked_at: now }
  if (p.newEvents > 0) update.last_new_event_at = now
  if (p.error) {
    update.last_error = p.error
    const { data } = await supabase.from('sources').select('error_count').eq('id', sourceId).maybeSingle()
    update.error_count = (data?.error_count || 0) + 1
  } else {
    update.last_error = null
    update.error_count = 0
  }
  await supabase.from('sources').update(update).eq('id', sourceId)
}

// ── Titles ───────────────────────────────────────────────────────────────────

const CANCEL_PREFIX = /^\s*[\[(]?\s*(?:cancell?ed|canceled|postponed)\s*[\])]?\s*[:\-–—!]*\s*/i
const CANCEL_ANYWHERE = /\b(?:cancell?ed|canceled|postponed)\b/i

/** "Canceled: Teen Advisory Board" → { title: "Teen Advisory Board", cancelled: true } */
export function readCancellation(title: string, description?: string | null, status?: string | null): { title: string; cancelled: boolean } {
  const raw = (title || '').trim()
  if (CANCEL_PREFIX.test(raw)) {
    const cleaned = raw.replace(CANCEL_PREFIX, '').trim()
    return { title: cleaned || raw, cancelled: true }
  }
  // "Teen Advisory Board (CANCELLED)" / "… - Canceled"
  const suffix = /\s*[\[(\-–—]\s*(?:cancell?ed|canceled|postponed)\s*[\])]?\s*$/i
  if (suffix.test(raw)) return { title: raw.replace(suffix, '').trim() || raw, cancelled: true }
  if ((status || '').toUpperCase() === 'CANCELLED') return { title: raw, cancelled: true }
  // Description that opens with the word (LibCal sometimes writes it there).
  if (description && /^\s*(?:this (?:event|program|class) (?:has been|is) )?(?:cancell?ed|canceled|postponed)\b/i.test(description)) {
    return { title: raw, cancelled: true }
  }
  return { title: raw, cancelled: false }
}

// ── Matching ─────────────────────────────────────────────────────────────────

/**
 * Is this incoming event one Townstir already has? Checked in order:
 *  1. this source's own id for it (event_sources.external_uid, then legacy events.ical_uid)
 *  2. same source, same date, similar title (the AI rewording a title between reads,
 *     or one read finding the event on two pages)
 *  3. another source, same town and date, same title words (cross-source duplicate)
 * Different times on the same day, or different ids from the source, are never the
 * same event (e.g. two Storytime sessions). Close-but-unsure cross-source pairs are
 * left for the Moderation Queue's "Also pending" flag rather than merged.
 *
 * Big imports (a library feed with hundreds of events) use createMatcher(): it loads
 * everything matching needs in a few queries up front and matches in memory.
 * findExistingEvent() is the one-off version for small imports.
 */
type MatchQuery = { externalUid?: string | null; title: string; date: string; time?: string | null; location?: string | null; address?: string | null }
type Row = Omit<ExistingEvent, 'snapshot' | 'matchedBy'>
type LinkInfo = { snapshot: Snapshot | null; uid: string | null }

export class MatchIndex {
  byDate = new Map<string, Row[]>()
  mine = new Map<number, LinkInfo>()          // this source's links: event id → snapshot + its id
  mineByUid = new Map<string, Row>()          // this source's id → event
  legacyByUid = new Map<string, Row>()        // events.ical_uid → event (feeds before event_sources)

  addEvent(row: Row) {
    const list = this.byDate.get(row.date) || []
    if (!list.some(r => r.id === row.id)) list.push(row)
    this.byDate.set(row.date, list)
    if (row.ical_uid && !this.legacyByUid.has(row.ical_uid)) this.legacyByUid.set(row.ical_uid, row)
  }
  addLink(row: Row, link: LinkInfo) {
    this.mine.set(row.id, link)
    if (link.uid) this.mineByUid.set(link.uid, row)
  }

  match(p: MatchQuery): ExistingEvent | null {
    const withLink = (row: Row, matchedBy: ExistingEvent['matchedBy']): ExistingEvent =>
      ({ ...row, snapshot: matchedBy === 'other source' ? null : this.mine.get(row.id)?.snapshot ?? null, matchedBy })

    // 1. Source id
    if (p.externalUid) {
      const own = this.mineByUid.get(p.externalUid) || this.legacyByUid.get(p.externalUid)
      if (own) return withLink(own, 'source id')
    }

    const candidates = this.byDate.get(p.date) || []
    if (!candidates.length) return null
    // Different times, or clearly different places, are never the same event.
    const timesConflict = (c: Row) => (!!(c.time && p.time) && !sameTime(c.time, p.time)) || differentPlaces(c, p)
    // Different ids from the source normally mean different events — except an
    // identical listing (same title words, date AND time): sources such as LibCal
    // list one session twice under two ids when it's in two of their calendars.
    const identical = (c: Row) => sameTitle(c.title, p.title) && !!c.time && !!p.time && sameTime(c.time, p.time)
    const differentIds = (c: Row) => {
      const theirUid = this.mine.get(c.id)?.uid || c.ical_uid
      return !!(p.externalUid && theirUid && theirUid !== p.externalUid) && !identical(c)
    }

    // 2. Same source: a reworded title (AI re-read) or the same event found on two pages.
    const best = candidates
      .filter(c => this.mine.has(c.id) && !differentIds(c) && !timesConflict(c))
      .map(c => ({ c, score: titleSimilarity(c.title, p.title) }))
      .filter(x => x.score >= 0.75)
      .sort((a, b) => b.score - a.score)[0]
    if (best) return withLink(best.c, 'same source')

    // 3. Another source (or added by hand): identical title words, no conflicting time.
    const other = candidates.find(c => !this.mine.has(c.id) && !differentIds(c) && !timesConflict(c) && sameTitle(c.title, p.title))
    return other ? withLink(other, 'other source') : null
  }

  /** Not the same event for sure, but close enough to hold a new one for a look. */
  likelyDuplicate(p: MatchQuery): Row | null {
    return (this.byDate.get(p.date) || []).find(c => looksLikeSameEvent(c, { title: p.title, time: p.time, location: p.location, address: p.address })) || null
  }
}

const PAGE = 1000
async function allPages<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1)
    if (error) { console.warn('match preload:', error.message); break }
    out.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return out
}

export type Matcher = {
  match: (p: MatchQuery) => ExistingEvent | null
  /** A same-day event with a similar title (any source) — for holding a new one for review. */
  likelyDuplicate: (p: MatchQuery) => { id: number; title: string } | null
  /** Ids the source itself rejected earlier (rejected_uids). */
  isRejectedUid: (uid: string | null | undefined) => boolean
  /** After saving: so later events in the same run match it (and its link is written by flush). */
  record: (row: Row, externalUid: string | null | undefined, snapshot: Snapshot) => void
  /** Writes every event_sources link from this run in a few batches. */
  flush: () => Promise<void>
}

/** Loads what matching needs for one import run of one source. */
export async function createMatcher(p: {
  sourceId: number | null
  town: string
  dates: string[]
  uids: string[]
}): Promise<Matcher> {
  const index = new MatchIndex()
  const rejected = new Set<string>()
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const dates = p.dates.filter(Boolean).sort()
  const uids = [...new Set(p.uids.filter(Boolean))]

  if (dates.length) {
    const rows = await allPages<Row>((from, to) => supabase
      .from('events').select(EVENT_FIELDS)
      .eq('town', p.town).gte('date', dates[0]).lte('date', dates[dates.length - 1])
      .neq('status', 'rejected').order('id').range(from, to) as any)
    rows.forEach(r => index.addEvent(r))
  }
  if (p.sourceId != null) {
    const links = await allPages<any>((from, to) => supabase
      .from('event_sources').select(`external_uid, snapshot, events!inner(${EVENT_FIELDS})`)
      .eq('source_id', p.sourceId).gte('events.date', today).order('event_id').range(from, to) as any)
    for (const l of links) {
      if (!l.events) continue
      index.addEvent(l.events)
      index.addLink(l.events, { snapshot: l.snapshot ?? null, uid: l.external_uid ?? null })
    }
  }
  for (let i = 0; i < uids.length; i += 200) {
    const chunk = uids.slice(i, i + 200)
    const [{ data: legacy }, { data: rej }] = await Promise.all([
      supabase.from('events').select(EVENT_FIELDS).in('ical_uid', chunk),
      supabase.from('rejected_uids').select('ical_uid').in('ical_uid', chunk),
    ])
    for (const r of (legacy || []) as unknown as Row[]) {
      if (r.ical_uid && !index.legacyByUid.has(r.ical_uid)) index.legacyByUid.set(r.ical_uid, r)
    }
    for (const r of rej || []) rejected.add(r.ical_uid)
  }

  const pending = new Map<number, { event_id: number; source_id: number; external_uid: string | null; snapshot: Snapshot; last_seen_at: string }>()
  return {
    match: q => index.match(q),
    likelyDuplicate: q => { const r = index.likelyDuplicate(q); return r ? { id: r.id, title: r.title } : null },
    isRejectedUid: uid => !!uid && rejected.has(uid),
    record: (row, externalUid, snapshot) => {
      index.addEvent(row)
      if (p.sourceId == null) return
      // An id this source already uses for a different event can't be reused (unique).
      const takenBy = externalUid ? index.mineByUid.get(externalUid) : undefined
      const uid = externalUid && (!takenBy || takenBy.id === row.id) ? externalUid : null
      index.addLink(row, { snapshot, uid })
      pending.set(row.id, { event_id: row.id, source_id: p.sourceId, external_uid: uid, snapshot, last_seen_at: new Date().toISOString() })
    },
    flush: async () => {
      const rows = [...pending.values()]
      pending.clear()
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500)
        const { error } = await supabase.from('event_sources').upsert(chunk, { onConflict: 'event_id,source_id' })
        if (error) {
          // One bad row (e.g. an id clash) shouldn't lose the rest — fall back to one at a time.
          console.warn('event_sources batch failed, retrying one by one:', error.message)
          for (const r of chunk) await linkEventSource(r.event_id, r.source_id, r.external_uid, r.snapshot)
        }
      }
    },
  }
}

/** One-off match for small imports (an AI page, a Sweetwater email). */
export async function findExistingEvent(p: MatchQuery & { sourceId: number | null; town: string }): Promise<ExistingEvent | null> {
  const m = await createMatcher({ sourceId: p.sourceId, town: p.town, dates: [p.date], uids: p.externalUid ? [p.externalUid] : [] })
  return m.match(p)
}

/** Record (or refresh) that this source lists this event, with what it said. */
export async function linkEventSource(eventId: number, sourceId: number | null, externalUid: string | null | undefined, snapshot: Snapshot) {
  if (sourceId == null) return
  const { error } = await supabase.from('event_sources').upsert(
    [{ event_id: eventId, source_id: sourceId, external_uid: externalUid || null, snapshot, last_seen_at: new Date().toISOString() }],
    { onConflict: 'event_id,source_id' }
  )
  if (error && /external_uid/.test(error.message)) {
    // This source already uses that id for another event (its own duplicate) — link without it.
    await supabase.from('event_sources').upsert(
      [{ event_id: eventId, source_id: sourceId, external_uid: null, snapshot, last_seen_at: new Date().toISOString() }],
      { onConflict: 'event_id,source_id' }
    )
  } else if (error) {
    console.warn('event_sources link failed:', error.message)
  }
}

// ── Applying what the source says now ───────────────────────────────────────

/**
 * Changes to make to an existing event from its source's latest listing.
 * A field is changed only when the source changed it since last time AND the
 * event still shows the old value (nobody edited it). With no snapshot (first
 * time this source is linked), nothing is overwritten — the snapshot is just recorded.
 * Only the source the event came from (matchedBy !== 'other source') updates fields.
 */
export function changesFromSource(
  existing: ExistingEvent,
  incoming: Snapshot & { cancelled: boolean },
  // AI page reading rewords titles and descriptions on every read, so AI sources
  // only update the schedule; feeds update everything.
  fields: (keyof Snapshot)[] = ['title', 'date', 'time', 'end_time', 'description'],
): Record<string, unknown> {
  const update: Record<string, unknown> = {}

  // Cancellation applies from any source that lists the event.
  if (incoming.cancelled && !existing.cancelled_at) update.cancelled_at = new Date().toISOString()
  if (!incoming.cancelled && existing.cancelled_at && existing.matchedBy !== 'other source') update.cancelled_at = null

  const prev = existing.snapshot
  if (!prev || existing.matchedBy === 'other source') return update

  for (const f of fields) {
    const was = norm(prev[f]), now = norm(incoming[f]), current = norm(existing[f as keyof ExistingEvent] as string | null)
    if (now === was) continue              // source didn't change it
    if (current !== was) continue          // edited in Admin — keep the edit
    if (f === 'description' && !now) continue
    if ((f === 'date' || f === 'title') && !now) continue
    update[f] = incoming[f] ?? null
  }
  return update
}

function norm(v: string | null | undefined): string {
  return (v || '').replace(/\s+/g, ' ').trim()
}

function escapeLikeValue(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`)
}
