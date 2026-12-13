import { supabaseAdmin as supabase } from './supabaseAdmin'

// Shared by every importer (iCal / Squarespace feeds, AI page reading, email):
//   - which `sources` row an import belongs to (creating it if an old screen
//     added the source before the Sources page existed)
//   - whether an incoming event is one Townstir already has (same source id,
//     same source + similar title, or another source's identical listing)
//   - recording every source that lists an event (`event_sources`) with what the
//     source said (`snapshot`), so a later sync only updates fields nobody edited
//   - cancellations ("Canceled: …" titles, iCal STATUS:CANCELLED, AI flag)
// Server-only.

export type SourceMethod = 'ical' | 'tribe' | 'squarespace' | 'ai_page' | 'email' | 'manual_annual'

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
  snapshot: Snapshot | null       // what THIS source said last time (null = not linked yet)
  matchedBy: 'source id' | 'same source' | 'other source'
}

const EVENT_FIELDS = 'id, title, date, time, end_time, description, status, cancelled_at, ical_uid, feed_id, status_before_removal'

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

function sameTitle(a: string, b: string): boolean {
  const A = [...titleWords(a)].sort().join(' '), B = [...titleWords(b)].sort().join(' ')
  return A.length > 0 && A === B
}

function sameTime(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (t: string | null | undefined) => (t || '').toLowerCase().replace(/\s+/g, '').replace(/^0/, '')
  return !!n(a) && n(a) === n(b)
}

// ── Matching ─────────────────────────────────────────────────────────────────

/**
 * Is this incoming event one Townstir already has? Checked in order:
 *  1. this source's own id for it (event_sources.external_uid, then legacy events.ical_uid)
 *  2. same source, same date, similar title (the AI rewording a title between reads,
 *     or one read finding the event on two pages) — or same source, same date and time
 *  3. another source, same town and date, same title words (cross-source duplicate)
 * Not matched → a new event. Close-but-unsure cross-source pairs are left for the
 * Moderation Queue's "Also pending" flag rather than merged automatically.
 */
export async function findExistingEvent(p: {
  sourceId: number | null
  externalUid?: string | null
  title: string
  date: string
  time?: string | null
  town: string
}): Promise<ExistingEvent | null> {
  // 1. Source id
  if (p.externalUid) {
    if (p.sourceId != null) {
      const { data } = await supabase
        .from('event_sources')
        .select(`snapshot, events!inner(${EVENT_FIELDS})`)
        .eq('source_id', p.sourceId)
        .eq('external_uid', p.externalUid)
        .limit(1)
      const row = data?.[0] as any
      if (row?.events) return { ...row.events, snapshot: row.snapshot ?? null, matchedBy: 'source id' }
    }
    const { data: legacy } = await supabase.from('events').select(EVENT_FIELDS).eq('ical_uid', p.externalUid).limit(1)
    if (legacy?.[0]) return { ...(legacy[0] as any), snapshot: await snapshotFor(legacy[0].id, p.sourceId), matchedBy: 'source id' }
  }

  // Everything in this town on this date (a handful of rows).
  const { data: sameDay } = await supabase
    .from('events')
    .select(EVENT_FIELDS)
    .eq('town', p.town)
    .eq('date', p.date)
    .neq('status', 'rejected')
    .limit(200)
  const candidates = (sameDay || []) as any[]
  if (!candidates.length) return null

  // Different times on the same day = different events (e.g. two Storytime sessions).
  const timesConflict = (c: any) => !!(c.time && p.time) && !sameTime(c.time, p.time)

  // Links from THIS source to those events, with the source's own ids.
  let mine = new Map<number, { snapshot: Snapshot | null; uid: string | null }>()
  if (p.sourceId != null) {
    const { data: links } = await supabase
      .from('event_sources')
      .select('event_id, snapshot, external_uid')
      .eq('source_id', p.sourceId)
      .in('event_id', candidates.map(c => c.id))
    mine = new Map((links || []).map((l: any) => [l.event_id, { snapshot: l.snapshot ?? null, uid: l.external_uid ?? null }]))
  }
  // The source itself gives them different ids → it says they're different events.
  const differentIds = (c: any) => {
    const link = mine.get(c.id)
    const theirUid = link?.uid || c.ical_uid
    return !!(p.externalUid && theirUid && theirUid !== p.externalUid)
  }

  // 2. Same source: a reworded title (AI re-read) or the same event found on two pages.
  if (p.sourceId != null) {
    const best = candidates
      .filter(c => mine.has(c.id) && !differentIds(c) && !timesConflict(c))
      .map(c => ({ c, score: titleSimilarity(c.title, p.title) }))
      .filter(x => x.score >= 0.75)
      .sort((a, b) => b.score - a.score)[0]
    if (best) return { ...best.c, snapshot: mine.get(best.c.id)?.snapshot ?? null, matchedBy: 'same source' }
  }

  // 3. Another source (or added by hand): identical title words, no conflicting time.
  const other = candidates.find(c => !mine.has(c.id) && !differentIds(c) && !timesConflict(c) && sameTitle(c.title, p.title))
  if (other) return { ...other, snapshot: null, matchedBy: 'other source' }
  return null
}

async function snapshotFor(eventId: number, sourceId: number | null): Promise<Snapshot | null> {
  if (sourceId == null) return null
  const { data } = await supabase.from('event_sources').select('snapshot').eq('event_id', eventId).eq('source_id', sourceId).maybeSingle()
  return (data?.snapshot as Snapshot) ?? null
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
