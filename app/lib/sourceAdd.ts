import { supabaseAdmin as supabase } from './supabaseAdmin'
import { importFeed } from './importFeed'
import { saveExtractedEvents } from './extractPage'
import { ensureSource, markSourceChecked, STRUCTURED_METHODS } from './eventMatch'
import { readTribe, readJsonLd, readRevize, readBiblioCommons } from './structuredEvents'
import { fetchSource } from './fetchSource'
import { findSourceOrg, stopAiSource } from './sourceActions'
import { detectSource, methodLabel, type DetectOption } from './detectSource'
import { escapeLike } from './escapeLike'

// Adding a source (Discover, Sources → Add source), reading the no-AI kinds
// (WordPress events, event data on the page), and switching an AI-read source to
// a free one (monthly re-check). Part 4 of project doc "Plan — one Sources page".
// No auth here — callers check the admin first. Server-only.

type StructuredSource = { id: number; town: string; organization: string; is_aggregator: boolean; method: string; urls: string[] }

export type AddResult = { ok: true; sourceId: number | null; message: string; imported: number } | { ok: false; error: string }

// ── Reading WordPress events / page event data ───────────────────────────────

/** Check a 'tribe' or 'jsonld' source now. Free: no AI except categorizing new events. */
export async function importStructured(source: StructuredSource): Promise<{ imported: number; updated: number; found: number; skipped?: number; error?: string }> {
  const url = source.urls[0]
  if (!url) {
    await markSourceChecked(source.id, { newEvents: 0, error: 'This source has no address.' })
    return { imported: 0, updated: 0, found: 0, error: 'This source has no address.' }
  }
  let events
  if (source.method === 'tribe') {
    const read = await readTribe(url)
    if (!read.ok) {
      await markSourceChecked(source.id, { newEvents: 0, error: `WordPress events: ${read.problem}` })
      return { imported: 0, updated: 0, found: 0, error: read.problem }
    }
    events = read.events
  } else if (source.method === 'bibliocommons') {
    const read = await readBiblioCommons(url)
    if (!read.ok) {
      await markSourceChecked(source.id, { newEvents: 0, error: `Library calendar (BiblioCommons): ${read.problem}` })
      return { imported: 0, updated: 0, found: 0, error: read.problem }
    }
    events = read.events
  } else if (source.method === 'revize') {
    const read = await readRevize(url)
    if (!read.ok) {
      await markSourceChecked(source.id, { newEvents: 0, error: `Revize calendar: ${read.problem}` })
      return { imported: 0, updated: 0, found: 0, error: read.problem }
    }
    events = read.events
  } else {
    const page = await fetchSource(url, 20000)
    if (!page.ok) {
      await markSourceChecked(source.id, { newEvents: 0, error: `Couldn’t open the page: ${page.problem}` })
      return { imported: 0, updated: 0, found: 0, error: page.problem }
    }
    events = readJsonLd(page.text, url)
  }
  const saved = events.length
    ? await saveExtractedEvents({ events, websiteUrl: siteLink(source.method, url), organization: source.organization, isAggregator: source.is_aggregator, town: source.town, sourceId: source.id, aiRead: false })
    : { imported: 0, updated: 0, skipped: 0, results: [] }
  await markSourceChecked(source.id, { newEvents: saved.imported })
  return { imported: saved.imported, updated: saved.updated, found: events.length, skipped: saved.skipped }
}

/** Where an event with no link of its own points: the org's calendar page, not the data address. */
function siteLink(method: string, url: string): string {
  if (method === 'tribe') return url.replace(/\/wp-json\/.*$/, '/events/')
  if (method === 'revize') return url.replace(/\/_assets_\/.*$/, '/calendar')
  return url
}

/** Remove a no-AI source: deletes the events only it lists; events another source also lists stay. */
export async function removeStructuredSource(sourceId: number): Promise<{ error?: string; eventsDeleted: number; eventsKept: number }> {
  const { data: links, error } = await supabase.from('event_sources').select('event_id').eq('source_id', sourceId).limit(5000)
  if (error) return { error: error.message, eventsDeleted: 0, eventsKept: 0 }
  const ids = (links || []).map(l => l.event_id)
  const shared = new Set<number>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('event_sources').select('event_id').in('event_id', ids.slice(i, i + 200)).neq('source_id', sourceId)
    for (const l of data || []) shared.add(l.event_id)
  }
  const toDelete = ids.filter(id => !shared.has(id))
  let deleted = 0
  for (let i = 0; i < toDelete.length; i += 200) {
    const { count, error: delError } = await supabase.from('events').delete({ count: 'exact' }).in('id', toDelete.slice(i, i + 200))
    if (delError) return { error: delError.message, eventsDeleted: deleted, eventsKept: 0 }
    deleted += count ?? 0
  }
  await supabase.from('sources').delete().eq('id', sourceId)
  return { eventsDeleted: deleted, eventsKept: ids.length - toDelete.length }
}

// ── Adding ───────────────────────────────────────────────────────────────────

/**
 * Records the organization and adds the chosen way of reading it.
 * Feeds and no-AI sources are imported right away; an AI page is read by the
 * next automatic check (batch, half price).
 */
export async function addSource(p: {
  town: string
  organization: string
  option: Pick<DetectOption, 'method' | 'url'>
  website?: string | null
  placeId?: string | null
  isAggregator?: boolean
}): Promise<AddResult> {
  const organization = p.organization.trim()
  if (!organization) return { ok: false, error: 'Organization name required.' }
  const { method } = p.option
  const url = withoutTracking(p.option.url)

  const { data: existing } = await supabase
    .from('sources')
    .select('id, method, urls')
    .eq('town', p.town)
    .ilike('organization', escapeLike(organization))
  const same = (existing || []).find(s => s.method === method && (method !== 'ical' || (s.urls || []).includes(url)))
  if (same) return { ok: false, error: `${organization} is already a source (${methodLabel(method)}).` }

  // One page, one source: a page that lists several organizations' events (a county
  // library calendar, a chamber) added once per organization duplicates every event
  // and credits each copy to the wrong organization (Marin library, Dec 15).
  const owner = await sourceReadingPage(url)
  if (owner && owner.organization.toLowerCase() !== organization.toLowerCase()) {
    return {
      ok: false,
      error: `This page is already read for ${owner.organization} (${owner.town}). If it lists several organizations’ events, keep one source for it and check “Lists other organizations’ events” — each event is then credited to its own organization.`,
    }
  }

  await saveOrganization({ name: organization, town: p.town, website: p.website || url, placeId: p.placeId, aiPage: method === 'ai_page' ? url : null })

  if (method === 'ical' || method === 'squarespace') {
    const result = await importFeed({ feedUrl: url, organization, town: p.town })
    if (result.status !== 200 || result.body?.error) return { ok: false, error: result.body?.error || 'The feed couldn’t be imported.' }
    const { data: src } = await supabase.from('sources').select('id').eq('town', p.town).ilike('organization', escapeLike(organization)).eq('method', method).maybeSingle()
    const n = result.body.imported || 0
    return { ok: true, sourceId: src?.id ?? null, imported: n, message: n ? `Connected — ${n} new events.` : 'Connected — no new events right now. Checked daily.' }
  }

  const sourceId = await ensureSource({ town: p.town, organization, method, urls: [url], isAggregator: p.isAggregator })
  if (sourceId == null) return { ok: false, error: 'Couldn’t save the source.' }

  if (STRUCTURED_METHODS.includes(method)) {
    const r = await importStructured({ id: sourceId, town: p.town, organization, is_aggregator: !!p.isAggregator, method, urls: [url] })
    if (r.error) return { ok: false, error: r.error }
    return { ok: true, sourceId, imported: r.imported, message: r.imported ? `Connected — ${r.imported} new events.` : 'Connected — no new events right now. Checked daily.' }
  }

  // AI page: the automatic checks read it within the next run or two.
  return { ok: true, sourceId, imported: 0, message: 'Added — the page will be read by the next automatic check (events arrive within a few hours).' }
}

// Tracking parameters copied along with a link ("_gl=…", "utm_source=…") aren't part of the page.
const TRACKING = /^(_gl|_ga|_gid|utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i

/** The address without tracking parameters. */
export function withoutTracking(url: string): string {
  try {
    const u = new URL(url)
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
    return u.href
  } catch { return url }
}

/**
 * The same page however it's written: "https://www.Example.org/Events/?b=2&a=1&utm_source=x"
 * → "example.org/events?a=1&b=2". Real parameters count — a library calendar filtered
 * to one branch (?locations=MN) is a different page from another branch's.
 */
function samePageKey(url: string): string | null {
  try {
    const u = new URL(withoutTracking(url))
    const params = [...u.searchParams.entries()].map(([k, v]) => `${k.toLowerCase()}=${v}`).sort().join('&')
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.toLowerCase().replace(/\/+$/, '')}${params ? `?${params}` : ''}`
  } catch { return null }
}

/** A source (any town) that already reads this page, if any. */
async function sourceReadingPage(url: string): Promise<{ organization: string; town: string } | null> {
  const key = samePageKey(url)
  if (!key) return null
  const host = key.split(/[/?]/)[0]
  const [{ data: sources }, { data: orgs }] = await Promise.all([
    supabase.from('sources').select('organization, town, urls').limit(2000),
    supabase.from('organizations').select('name, town, website_url, extra_urls').ilike('website_url', `%${escapeLike(host)}%`),
  ])
  for (const s of sources || []) {
    if ((s.urls || []).some((u: string) => samePageKey(u) === key)) return { organization: s.organization, town: s.town }
  }
  for (const o of orgs || []) {
    if ([o.website_url, ...(o.extra_urls || [])].some((u: string) => u && samePageKey(u) === key)) return { organization: o.name, town: o.town }
  }
  return null
}

/** Creates or updates the organizations row. Only AI pages go in website_url (the Saved Source pages). */
async function saveOrganization(p: { name: string; town: string; website: string; placeId?: string | null; aiPage: string | null }) {
  const { data: org } = await supabase
    .from('organizations')
    .select('id, website, website_url, extra_urls, place_id')
    .ilike('name', escapeLike(p.name))
    .limit(1)
    .maybeSingle()
  if (!org) {
    await supabase.from('organizations').insert([{
      name: p.name, town: p.town, website: p.website, website_url: p.aiPage, place_id: p.placeId || null, verified: false, is_aggregator: false,
    }])
    return
  }
  const update: Record<string, unknown> = {}
  if (!org.website) update.website = p.website
  if (p.placeId && !org.place_id) update.place_id = p.placeId
  if (p.aiPage) {
    if (!org.website_url) update.website_url = p.aiPage
    else if (org.website_url !== p.aiPage && !(org.extra_urls || []).includes(p.aiPage)) update.extra_urls = [...(org.extra_urls || []), p.aiPage]
  }
  if (Object.keys(update).length) await supabase.from('organizations').update(update).eq('id', org.id)
}

// ── Monthly: move AI-read sources to free ones ───────────────────────────────

export type RedetectOutcome = { organization: string; switchedTo?: string; kept?: string }

/**
 * Looks for a free way to read an AI source. Switches automatically (Cindie, Dec 14)
 * when the free one lists at least half as many upcoming events as the AI source has;
 * existing events move to the new source so they aren't added twice.
 */
export async function redetectAiSource(source: { id: number; town: string; organization: string; is_aggregator: boolean; pages: string[] }): Promise<RedetectOutcome> {
  const now = new Date().toISOString()
  await supabase.from('sources').update({ last_detected_at: now }).eq('id', source.id)
  // Aggregators list other orgs' events; a feed found on them isn't the same thing.
  if (source.is_aggregator || !source.pages.length) return { organization: source.organization }

  const found = await detectSource(source.pages[0], { orgName: source.organization, town: source.town })
  if (!found.ok || found.best.method === 'ai_page') return { organization: source.organization }
  const option = found.best
  // A town's calendar has many categories; switch only to one named for this org.
  if (option.label.startsWith('City calendar feed') && !option.matchesOrg) {
    const kept = `Found the town’s calendar feeds, but none is clearly ${source.organization}’s — still reading the page. Add the right one from Sources → Add source.`
    await supabase.from('sources').update({ note: kept }).eq('id', source.id)
    return { organization: source.organization, kept }
  }

  const { count } = await supabase
    .from('event_sources')
    .select('event_id, events!inner(date, status)', { count: 'exact', head: true })
    .eq('source_id', source.id)
    .gte('events.date', now.slice(0, 10))
    .in('events.status', ['approved', 'pending'])
  const current = count ?? 0
  if ((option.upcoming || 0) < Math.max(1, Math.ceil(current / 2))) {
    const kept = `Found ${option.label} (${option.upcoming} upcoming) but it lists fewer events than the page — still reading the page.`
    await supabase.from('sources').update({ note: kept }).eq('id', source.id)
    return { organization: source.organization, kept }
  }

  // New source first, then move the AI source's event links onto it, then import.
  const newId = await ensureSource({ town: source.town, organization: source.organization, method: option.method, urls: [option.url], isAggregator: source.is_aggregator })
  if (newId == null) return { organization: source.organization }
  const { error: moveError } = await supabase.rpc('move_event_sources', { from_source: source.id, to_source: newId })
  if (moveError) {
    console.error('move_event_sources failed:', moveError.message)
    return { organization: source.organization }
  }
  // Keep the trusted setting the admin chose for the old source (before importing,
  // so new events follow it).
  const { data: old } = await supabase.from('sources').select('trusted').eq('id', source.id).maybeSingle()
  if (old) await supabase.from('sources').update({ trusted: old.trusted }).eq('id', newId)

  if (option.method === 'ical' || option.method === 'squarespace') {
    await importFeed({ feedUrl: option.url, organization: source.organization, town: source.town })
  } else {
    await importStructured({ id: newId, town: source.town, organization: source.organization, is_aggregator: source.is_aggregator, method: option.method, urls: [option.url] })
  }

  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' })
  await supabase.from('sources').update({
    note: `Switched from AI page reading on ${day} — free now.`,
  }).eq('id', newId)

  const org = await findSourceOrg(source.organization)
  if (org) await stopAiSource(org, source.town)
  else await supabase.from('sources').delete().eq('id', source.id)
  return { organization: source.organization, switchedTo: option.label }
}
