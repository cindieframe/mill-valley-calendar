import { supabaseAdmin as supabase } from './supabaseAdmin'
import { importFeed, type ImportFeedResult } from './importFeed'
import { extractFromPage } from './extractPage'
import { ensureSource, markSourceChecked } from './eventMatch'
import { cleanUrls } from './sourcePages'

// The work behind a source's buttons, shared by the old Import tabs
// (Connected feeds → Sync now / Remove, Saved Sources → Re-extract) and the
// Sources page (Check now / Remove), so both do exactly the same thing.
// No auth here — callers check the admin first. Server-only.

type FeedRow = { id: number; organization: string; url: string; town: string }

/** Re-import one connected feed now (Sync now / Check now). */
// detailsLimit: missing descriptions to fill (an admin waiting: 40; automatic checks: 6, 0 at the AI cap).
export async function syncFeed(feed: FeedRow, town: string, detailsLimit = 40): Promise<ImportFeedResult> {
  // Same organization-name rule as the daily sync: prefer the org's display name.
  const { data: orgs } = await supabase
    .from('organizations')
    .select('name, canonical_name')
    .or(`name.ilike.${escapeOr(feed.organization)},canonical_name.ilike.${escapeOr(feed.organization)}`)
    .limit(1)
  const organization = orgs?.[0]?.name || feed.organization

  const result = await importFeed({ feedUrl: feed.url, organization, town, detailsLimit })
  if (result.status === 200) {
    await supabase.from('ical_feeds').update({ last_synced: new Date().toISOString() }).eq('id', feed.id)
  }
  return result
}

/**
 * Disconnect a feed and delete the events only it listed. Events another source
 * also lists (event_sources) are kept and unlinked — removing one source never
 * deletes another source's events. rejected_uids is left untouched.
 */
export async function removeFeed(feedId: number): Promise<{ error?: string; eventsDeleted: number; eventsKept: number }> {
  const { data: source } = await supabase.from('sources').select('id').eq('legacy_feed_id', feedId).maybeSingle()

  const { data: feedEvents, error: listError } = await supabase.from('events').select('id').eq('feed_id', feedId)
  if (listError) return { error: listError.message, eventsDeleted: 0, eventsKept: 0 }
  const ids = (feedEvents || []).map(e => e.id)

  const shared = new Set<number>()
  if (source && ids.length) {
    for (let i = 0; i < ids.length; i += 200) {
      const { data: links } = await supabase
        .from('event_sources')
        .select('event_id')
        .in('event_id', ids.slice(i, i + 200))
        .neq('source_id', source.id)
      for (const l of links || []) shared.add(l.event_id)
    }
  }
  const toDelete = ids.filter(e => !shared.has(e))
  const toKeep = ids.filter(e => shared.has(e))

  // Events first: if this fails the feed stays connected and nothing is half-removed.
  let deleted = 0
  for (let i = 0; i < toDelete.length; i += 200) {
    const { count, error } = await supabase.from('events').delete({ count: 'exact' }).in('id', toDelete.slice(i, i + 200))
    if (error) return { error: error.message, eventsDeleted: deleted, eventsKept: 0 }
    deleted += count ?? 0
  }
  for (let i = 0; i < toKeep.length; i += 200) {
    await supabase.from('events').update({ feed_id: null }).in('id', toKeep.slice(i, i + 200))
  }

  const { error: deleteError } = await supabase.from('ical_feeds').delete().eq('id', feedId)
  if (deleteError) return { error: deleteError.message, eventsDeleted: deleted, eventsKept: toKeep.length }
  if (source) await supabase.from('sources').delete().eq('id', source.id)   // its event links go with it
  return { eventsDeleted: deleted, eventsKept: toKeep.length }
}

const PAGE_CONCURRENCY = 3

/**
 * Read an organization's pages for events (Re-extract / Check now on an AI source).
 * Pages are read in parallel but saved one at a time, so an event listed on two
 * pages is saved once. Returns per-page results; callers shape the response.
 */
export async function extractPages(p: { organization: string; town: string; isAggregator: boolean; pages: string[] }) {
  const sourceId = await ensureSource({ town: p.town, organization: p.organization, method: 'ai_page', urls: p.pages, isAggregator: p.isAggregator })

  let saving: Promise<unknown> = Promise.resolve()
  const saveInOrder = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = saving.then(fn, fn)
    saving = run.catch(() => {})
    return run
  }

  const pageResults = await mapWithConcurrency(p.pages, PAGE_CONCURRENCY, websiteUrl =>
    extractFromPage({ websiteUrl, organization: p.organization, isAggregator: p.isAggregator, town: p.town, sourceId, saveInOrder })
  )
  const anySucceeded = pageResults.some(r => !r.body?.error)
  await markSourceChecked(sourceId, {
    newEvents: pageResults.reduce((n, r) => n + (r.body?.imported || 0), 0),
    error: anySucceeded ? null : (pageResults[0]?.body?.error || 'No page could be read'),
  })
  return { pageResults, anySucceeded, sourceId }
}

export type AiOrg = { id: number; name: string; website: string | null; website_url: string | null; extra_urls: string[] | null }

/** The organization behind an AI source (its pages live in organizations.website_url + extra_urls). */
export async function findSourceOrg(name: string): Promise<AiOrg | null> {
  const { data } = await supabase
    .from('organizations')
    .select('id, name, website, website_url, extra_urls')
    .ilike('name', escapeLike(name))
    .limit(1)
    .maybeSingle()
  return data
}

/** Pages an AI source reads: the organization's Saved Source pages, else the copy on the source row. */
export function aiSourcePages(org: AiOrg | null, sourceUrls: string[]): string[] {
  return cleanUrls(org ? [org.website_url, ...(org.extra_urls || [])] : sourceUrls)
}

/** Stop reading an organization's pages with AI; the organization and its events stay. */
export async function stopAiSource(org: { id: number; name: string; website: string | null; website_url: string | null }, town: string) {
  const { error } = await supabase
    .from('organizations')
    .update({ website_url: null, extra_urls: [], ...(org.website ? {} : { website: org.website_url }) })
    .eq('id', org.id)
  if (error) return { error: error.message }
  await supabase.from('sources').delete().eq('method', 'ai_page').eq('town', town).ilike('organization', escapeLike(org.name))
  return {}
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

// Quote a value for a PostgREST or() filter (names can contain commas, periods, apostrophes).
function escapeOr(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`)
}
