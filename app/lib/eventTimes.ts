import Anthropic from '@anthropic-ai/sdk'
import { supabaseAdmin as supabase } from './supabaseAdmin'
import { logAiUsage, estimateCostUsd } from './aiUsage'
import { readPage } from './pageReader'
import { jsonLdEvents, pageText, focusOn } from './eventDetails'
import { readIsoDate } from './structuredEvents'
import { todayPT } from './dates'

// Missing times (Dec 17, 2026). Events that arrive with no time, or "All day" from
// an AI page read (often a wrong guess — 142 Throckmorton's 7:30 PM chorus concert),
// get their start (and end) time from the event's OWN page, for every source:
//   1. schema.org Event data on the page (free)
//   2. AI reading the page text (small model, about $0.002 per event; skipped when
//      the monthly AI cap is reached)
// Pages that load with JavaScript (ticket sites like OvationTix) are opened in a real
// browser by readPage. Each event is checked once (events.time_checked_at); a page that
// couldn't be opened is tried again on a later run. Runs a few events at a time inside
// the automatic checks (app/lib/autoChecks.ts). Nothing is invented: no time on the
// page → the event stays as it is.

const TIMES_MODEL = 'claude-haiku-4-5-20251001'
const CONCURRENCY = 3
const MAX_TRIES = 3
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 })

/** The held-for-review reasons this fills in (app/lib/approval.ts). */
export const NO_TIME_REASON = 'No time'
export const ALL_DAY_REASON = 'All day — check the time'

type Found = { time: string; end_time: string | null; via: 'json-ld' | 'ai' }
type Outcome = { found: Found | null; retry: boolean; problem?: string }

/** "7:30 PM" / "7:30pm" / "19:30" → "7:30 PM"; anything else → null. */
export function normalizeClock(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = value.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2] || 0)
  const ap = (m[3] || '').toLowerCase().replace(/\./g, '')
  if (!ap && !m[2]) return null              // a bare "7" isn't a time
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(min).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

function fromJsonLd(html: string, title: string, date: string): Found | null {
  const events = jsonLdEvents(html)
  if (!events.length) return null
  const t = title.toLowerCase()
  const named = events.filter(e => typeof e.name === 'string' && (e.name.toLowerCase().includes(t) || t.includes(e.name.toLowerCase())))
  for (const ev of named.length ? named : events.length === 1 ? events : []) {
    const start = readIsoDate(ev.startDate)
    if (!start || start.date !== date || !start.time || start.time === 'All day' || start.time === '12:00 AM') continue
    const end = readIsoDate(ev.endDate)
    return { time: start.time, end_time: end && end.date === date && end.time && end.time !== 'All day' ? end.time : null, via: 'json-ld' }
  }
  return null
}

// null = the page gives no time for this event; undefined = the AI call failed.
async function fromAi(text: string, title: string, date: string): Promise<Found | null | undefined> {
  if (text.length < 80) return null
  const prompt = `Below is the text of an event's web page. Find the START time of this event on this date:
Event: ${title}
Date: ${date}

Rules:
- Use only times stated on the page for this event. Never guess.
- start: the time the event itself starts (not doors open, ticket sales, or a different date's showing). end: when it ends, if stated.
- If the page gives no time for this event on this date, or says it is all day, answer null.

Reply with JSON only: {"start": "7:30 PM" or null, "end": "9:00 PM" or null}

PAGE TEXT:
${text.slice(0, 8000)}`
  try {
    const res = await anthropic.messages.create({ model: TIMES_MODEL, max_tokens: 60, messages: [{ role: 'user', content: prompt }] })
    await logAiUsage({ purpose: 'describe', model: TIMES_MODEL, usage: res.usage })
    const reply = res.content[0]?.type === 'text' ? res.content[0].text : ''
    const parsed = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1))
    const time = normalizeClock(parsed.start)
    if (!time) return null
    return { time, end_time: normalizeClock(parsed.end), via: 'ai' }
  } catch (err) {
    console.error('Event time AI failed for:', title, err)
    return undefined
  }
}

export async function findEventTime(ev: { url: string; title: string; date: string }, allowAi: boolean): Promise<Outcome> {
  const page = await readPage(ev.url)
  if (!page.ok) return { found: null, retry: true, problem: page.problem }
  const ld = fromJsonLd(page.html, ev.title, ev.date)
  if (ld) return { found: ld, retry: false }
  if (!allowAi) return { found: null, retry: true }      // no AI left this run: try again later
  const ai = await fromAi(focusOn(pageText(page.html), ev.title), ev.title, ev.date)
  if (ai === undefined) return { found: null, retry: true, problem: 'AI request failed' }
  return { found: ai, retry: false }
}

/** Removes the "no time" holds from a review reason once a time is known. */
export function withoutTimeReasons(reason: string | null): string | null {
  if (!reason) return null
  const rest = reason.split(' · ').filter(r => r !== NO_TIME_REASON && r !== ALL_DAY_REASON)
  return rest.length ? rest.join(' · ') : null
}

/** A link is the event's own page unless it's a site's front page or other events use it too. */
function ownPageLinks<T extends { website: string | null; title: string }>(events: T[], shared: Map<string, Set<string>>): T[] {
  return events.filter(e => {
    if (!e.website || !/^https?:\/\//i.test(e.website)) return false
    try { if (new URL(e.website).pathname.replace(/\/+$/, '') === '') return false } catch { return false }
    const titles = shared.get(e.website)
    return !titles || titles.size <= 1
  })
}

export type TimesResult = { checked: number; found: number; aiCalls: number }

/**
 * Fills times for up to `limit` upcoming events. maxAiUsd: AI spending allowed this
 * run (0 = only the free schema.org step).
 */
export async function fillMissingTimes(p: { limit: number; maxAiUsd: number; deadline: number }): Promise<TimesResult> {
  const result: TimesResult = { checked: 0, found: 0, aiCalls: 0 }
  const { data: rows, error } = await supabase
    .from('events')
    .select('id, title, date, time, website, status, review_reason, time_check_tries')
    .in('status', ['approved', 'pending'])
    .gte('date', todayPT())
    .is('time_checked_at', null)
    .lt('time_check_tries', MAX_TRIES)
    .or('time.is.null,time.eq.,time.ilike.all day')
    .order('date')
    .limit(p.limit * 4)
  if (error) {
    // Column not added yet (SQL not run) — skip quietly.
    console.warn('Missing-times check skipped:', error.message)
    return result
  }
  let candidates = (rows || []) as { id: number; title: string; date: string; time: string | null; website: string | null; status: string; review_reason: string | null; time_check_tries: number | null }[]
  if (!candidates.length) return result

  // "All day" from published data (calendar feeds, WordPress, library calendars) is the
  // organizer's own answer — only an AI page read's "All day" is a guess worth checking.
  const allDayIds = candidates.filter(e => (e.time || '').trim()).map(e => e.id)
  const guessed = new Set<number>()
  for (let i = 0; i < allDayIds.length; i += 200) {
    const { data } = await supabase.from('event_sources').select('event_id, sources!inner(method)').in('event_id', allDayIds.slice(i, i + 200))
    for (const r of (data || []) as any[]) if (['ai_page', 'email'].includes(r.sources?.method)) guessed.add(r.event_id)
  }
  const trustedAllDay = allDayIds.filter(id => !guessed.has(id))
  for (let i = 0; i < trustedAllDay.length; i += 200) {
    await supabase.from('events').update({ time_checked_at: new Date().toISOString() }).in('id', trustedAllDay.slice(i, i + 200))
  }
  candidates = candidates.filter(e => !(e.time || '').trim() || guessed.has(e.id))
  if (!candidates.length) return result

  // Links other upcoming events use too are list pages, not this event's page.
  const links = [...new Set(candidates.map(e => e.website).filter(Boolean))] as string[]
  const shared = new Map<string, Set<string>>()
  for (let i = 0; i < links.length; i += 100) {
    const { data } = await supabase.from('events').select('title, website').in('website', links.slice(i, i + 100)).gte('date', todayPT()).neq('status', 'rejected')
    for (const r of data || []) {
      const s = shared.get(r.website) || new Set<string>()
      s.add(String(r.title).trim().toLowerCase())
      shared.set(r.website, s)
    }
  }
  const now = new Date().toISOString()
  const usable = ownPageLinks(candidates, shared)
  const unusable = candidates.filter(e => !usable.includes(e)).map(e => e.id)
  // No page of its own: nothing to read — mark checked so it isn't picked again.
  for (let i = 0; i < unusable.length; i += 200) {
    await supabase.from('events').update({ time_checked_at: now }).in('id', unusable.slice(i, i + 200))
  }

  const perCall = estimateCostUsd(TIMES_MODEL, 9000, 60, false)
  let aiLeft = p.maxAiUsd
  const batch = usable.slice(0, p.limit)
  const pageCache = new Map<string, Promise<Outcome>>()
  for (let i = 0; i < batch.length && Date.now() < p.deadline; i += CONCURRENCY) {
    await Promise.all(batch.slice(i, i + CONCURRENCY).map(async ev => {
      const key = `${ev.website}|${ev.date}`
      if (!pageCache.has(key)) {
        const allowAi = aiLeft >= perCall
        if (allowAi) aiLeft -= perCall
        pageCache.set(key, findEventTime({ url: ev.website!, title: ev.title, date: ev.date }, allowAi).then(o => {
          if (allowAi && !o.found?.via?.startsWith('json')) result.aiCalls++
          return o
        }))
      }
      const outcome = await pageCache.get(key)!
      result.checked++
      // Page couldn't be opened (or AI failed): try again on a later run, up to MAX_TRIES.
      if (outcome.retry && !outcome.found) {
        await supabase.from('events').update({ time_check_tries: (ev.time_check_tries || 0) + 1 }).eq('id', ev.id)
        return
      }
      const update: Record<string, unknown> = { time_checked_at: now }
      if (outcome.found) {
        update.time = outcome.found.time
        if (outcome.found.end_time) update.end_time = outcome.found.end_time
        update.review_reason = withoutTimeReasons(ev.review_reason)
      }
      const { error: upErr } = await supabase.from('events').update(update).eq('id', ev.id)
      if (!upErr && outcome.found) result.found++
    }))
  }
  return result
}
