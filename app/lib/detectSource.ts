import { fetchSource } from './fetchSource'
import { parseICal } from './importFeed'
import { findSquarespaceEventList, parseSquarespaceEvents } from './squarespace'
import { readTribe, tribeApiUrl, readJsonLd, readRevize, revizeDataUrl, readBiblioCommons, parseBiblioCommons } from './structuredEvents'
import { readPage, countEventDates, visibleText } from './pageReader'
import type { SourceMethod } from './eventMatch'

// Finds the best way to read an organization's events, cheapest first (part 4 of
// project doc "Plan — one Sources page"). Used by Discover, Sources → Add source,
// and the monthly re-check that moves AI-read sources to free ones.
//
// Order: calendar feed (incl. city CivicPlus calendars) → WordPress events →
// Squarespace → schema.org event data on the page → AI page reading.
// Looks only — saves nothing and makes no AI calls. Server-only.

export type DetectMethod = Extract<SourceMethod, 'ical' | 'tribe' | 'squarespace' | 'jsonld' | 'revize' | 'bibliocommons' | 'ai_page'>

export type DetectOption = {
  method: DetectMethod
  url: string                     // what the source reads: feed / API / page address
  label: string                   // plain words for the admin
  upcoming: number | null         // null for AI (unknown until read)
  sample: { title: string; date: string }[]
  note?: string
  noEvents?: boolean              // AI option for a page that shows no event dates, even in a browser
  matchesOrg?: boolean            // city calendar category whose name fits the org ("Library Calendar" ↔ "San Anselmo Library")
}

export type DetectResult =
  | { ok: true; inputUrl: string; eventsPage: string; best: DetectOption; others: DetectOption[]; notes: string[] }
  | { ok: false; problem: string }

const LABEL: Record<DetectMethod, string> = {
  ical: 'Calendar feed',
  tribe: 'WordPress events',
  squarespace: 'Squarespace events',
  jsonld: 'Event data on the page',
  revize: 'Revize calendar',
  bibliocommons: 'Library calendar (BiblioCommons)',
  ai_page: 'Reads page (AI)',
}
// Tie-break when two free options list the same number of events.
const PRIORITY: DetectMethod[] = ['ical', 'bibliocommons', 'tribe', 'revize', 'squarespace', 'jsonld']

const EVENT_WORDS = ['event', 'calendar', 'whats-on', 'what-s-on', 'whatson', 'shows', 'concert', 'performance', 'schedule', 'happening', 'programs', 'classes', 'tickets', 'season']
const SKIP_WORDS = ['private', 'rental', 'wedding', 'catering', 'past', 'archive', 'login', 'cart', 'donate']
const MEETING_WORDS = /meeting|commission|council|board|committee|agenda|hearing/i

/** opts.orgName / opts.town: pick the city calendar category that belongs to this org. */
export async function detectSource(inputUrl: string, opts: { orgName?: string; town?: string } = {}): Promise<DetectResult> {
  let url: URL
  try { url = new URL(inputUrl.trim()) } catch { return { ok: false, problem: 'That isn’t a web address.' } }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, problem: 'That isn’t a web address.' }

  let first: { ok: true; text: string } | { ok: false; problem: string } = await fetchSource(url.href, 15000)
  if (!first.ok) {
    // Some sites refuse servers but open in a real browser (Book Passage, Dec 17).
    // The automatic checks read such pages the same way (readPage), so they can be added.
    const rendered = await readPage(url.href, { preferBrowser: true })
    if (!rendered.ok) return { ok: false, problem: `Couldn’t open that page: ${first.problem}.` }
    first = { ok: true, text: rendered.html }
  }

  // A calendar feed pasted directly.
  if (first.text.includes('BEGIN:VCALENDAR')) {
    const option = icalOption(url.href, first.text)
    return { ok: true, inputUrl: url.href, eventsPage: url.href, best: option, others: [], notes: [] }
  }

  // The page Google lists is often a homepage or a directory entry: find the events page.
  let eventsPage = url.href
  let eventsHtml = first.text
  if (!looksLikeEventsPage(url.href, first.text)) {
    const link = findEventsLink(first.text, url.href)
    if (link) {
      const page = await fetchSource(link, 15000)
      if (page.ok) { eventsPage = link; eventsHtml = page.text }
    }
  }
  const htmls = eventsPage === url.href ? [first.text] : [first.text, eventsHtml]
  const notes: string[] = []

  const [icalFound, civic, tribe, squarespace, revize, biblio] = await Promise.all([
    findIcalFeeds(url, htmls),
    findCivicPlusFeeds(url, htmls, notes, opts),
    findTribe(url.href),
    findSquarespace(eventsPage, eventsHtml),
    findRevize(url.href, htmls),
    findBiblioCommons(url.href, htmls),
  ])
  // No dates in the downloaded page: its events may load with JavaScript — look
  // again in a real browser before saying it has none (Revize, BiblioCommons, Wix).
  let datesSeen = countDates(eventsHtml)
  let rendered = false
  if (datesSeen === 0) {
    const page = await readPage(eventsPage)
    if (page.ok && page.via === 'browserless') {
      eventsHtml = page.html
      datesSeen = countDates(eventsHtml)
      rendered = true
    }
  }
  const jsonld = jsonLdOption(eventsHtml, eventsPage)

  const free = [...icalFound, ...civic, tribe, revize, biblio, squarespace, jsonld].filter((o): o is DetectOption => !!o)
  // Event data that covers only a few of the events the page shows (e.g. one featured event) isn't enough.
  const usable = free.filter(o => o.method !== 'jsonld' || (o.upcoming || 0) >= 3 || (o.upcoming || 0) * 2 >= datesSeen)

  const ai: DetectOption = {
    method: 'ai_page',
    url: eventsPage,
    label: LABEL.ai_page,
    upcoming: null,
    sample: [],
    note: datesSeen
      ? `The page mentions about ${datesSeen} dates${rendered ? ' (after it loads in a browser — Townstir reads it that way)' : ''}.`
      : whatPageShowed(eventsHtml),
    noEvents: datesSeen === 0,
  }

  // A city calendar category named for this org beats a bigger one that isn't
  // (San Anselmo Library → "Library Calendar", not the town's busiest calendar).
  const withEvents = usable.filter(o => (o.upcoming || 0) > 0)
    .sort((a, b) => Number(!!b.matchesOrg) - Number(!!a.matchesOrg) || (b.upcoming! - a.upcoming!) || PRIORITY.indexOf(a.method) - PRIORITY.indexOf(b.method))
  let best: DetectOption
  if (withEvents.length) {
    best = withEvents[0]
  } else {
    // No free option lists anything right now. A WordPress events calendar is reliable
    // even when empty; an empty feed is chosen only if the page shows no events either.
    const emptyOk = usable.find(o => o.method === 'tribe' || o.method === 'revize' || o.method === 'bibliocommons') || (datesSeen < 3 ? usable.find(o => o.method === 'ical') : undefined)
    best = emptyOk ? { ...emptyOk, note: 'No upcoming events right now — it will be checked daily.' } : ai
  }
  const others = [...usable.filter(o => o !== best && o.url !== best.url), ...(best.method === 'ai_page' ? [] : [ai])]
  return { ok: true, inputUrl: url.href, eventsPage, best, others, notes }
}

// ── Finding the events page ──────────────────────────────────────────────────

function looksLikeEventsPage(pageUrl: string, html: string): boolean {
  const path = new URL(pageUrl).pathname.toLowerCase()
  if (EVENT_WORDS.some(w => path.includes(w))) return true
  return countDates(html) >= 6
}

function findEventsLink(html: string, pageUrl: string): string | null {
  const origin = new URL(pageUrl).origin
  const scored: { href: string; score: number }[] = []
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href: string
    try { href = new URL(m[1], pageUrl).href } catch { continue }
    if (!href.startsWith(origin)) continue
    const path = new URL(href).pathname.toLowerCase()
    const text = m[2].replace(/<[^>]+>/g, ' ').toLowerCase()
    if (SKIP_WORDS.some(w => path.includes(w))) continue
    if (/\.(png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|zip|mp[34])$/i.test(path)) continue
    let score = 0
    for (const w of EVENT_WORDS) {
      if (path.includes(w)) score += 2
      if (text.includes(w.replace(/-/g, ' '))) score += 1
    }
    if (!score) continue
    score -= path.split('/').filter(Boolean).length * 0.5   // prefer /events over /events/2026/some-show
    scored.push({ href: href.replace(/\/$/, ''), score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored[0]?.href || null
}

/** Distinct date-like phrases in the page's visible text (a rough events count). */
function countDates(html: string): number {
  return countEventDates(visibleText(html))
}

// ── Calendar feeds ───────────────────────────────────────────────────────────

function icalOption(feedUrl: string, text: string): DetectOption {
  const events = parseICal(text).filter((e: any) => !e.cancelled)
  return {
    method: 'ical',
    url: feedUrl,
    label: LABEL.ical,
    upcoming: events.length,
    sample: events.slice(0, 3).map((e: any) => ({ title: e.summary, date: e.dateStr })),
  }
}

async function tryFeed(candidate: string): Promise<DetectOption | null> {
  const res = await fetchSource(candidate, 8000)
  if (!res.ok || !res.text.includes('BEGIN:VCALENDAR')) return null
  return icalOption(candidate, res.text)
}

async function findIcalFeeds(url: URL, htmls: string[]): Promise<DetectOption[]> {
  const origin = url.origin
  const path = url.pathname.replace(/\/$/, '')
  const candidates = new Set<string>([
    `${origin}/events/?ical=1`,
    `${origin}${path}/?ical=1`,
    `${origin}/events/feed/ical`,
    `${origin}/calendar.ics`,
    `${origin}/events.ics`,
  ])
  // Feed links on the pages: .ics files, webcal://, Google Calendar, ?ical=1 (not CivicPlus — handled below).
  for (const html of htmls) {
    for (const m of html.matchAll(/["'](webcal:\/\/[^"']+|https?:\/\/[^"']+?\.ics(?:\?[^"']*)?|[^"'\s]*\?ical=1[^"']*)["']/gi)) {
      try { candidates.add(new URL(m[1].replace(/^webcal:/i, 'https:').replace(/&amp;/g, '&'), url.href).href) } catch { /* skip */ }
    }
  }
  const results = await Promise.all([...candidates].slice(0, 12).map(tryFeed))
  // The same feed reached by two addresses: keep one.
  const byFirstUid = new Map<string, DetectOption>()
  for (const r of results) if (r) byFirstUid.set(`${r.upcoming}|${r.sample[0]?.title}|${r.sample[0]?.date}`, r)
  return [...byFirstUid.values()]
}

/**
 * City sites on CivicPlus (cityofmillvalley.gov, novato.gov, larkspur.ca.gov) publish one
 * feed per calendar category at …/iCalendar.aspx?catID=N&feed=calendar, listed on /iCalendar.aspx.
 * Meeting calendars are left out (commission meetings were removed Dec 11).
 */
const GENERIC = new Set(['the', 'and', 'of', 'for', 'town', 'city', 'county', 'marin', 'calendar', 'events', 'event', 'community', 'public', 'main'])
function nameWords(name: string, town = ''): Set<string> {
  const skip = new Set([...GENERIC, ...town.toLowerCase().split(/\W+/)])
  return new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !skip.has(w)))
}

async function findCivicPlusFeeds(url: URL, htmls: string[], notes: string[], opts: { orgName?: string; town?: string }): Promise<DetectOption[]> {
  if (!htmls.some(h => /civicplus|civicengage|\/Calendar\.aspx|iCalendar\.aspx/i.test(h))) return []
  const list = await fetchSource(`${url.origin}/iCalendar.aspx`, 10000)
  if (!list.ok) return []
  const categories = new Map<string, string>()   // feed url → category name (the link text)
  for (const m of list.text.matchAll(/<a[^>]+href=["']([^"']*iCalendar\.aspx\?catID=(\d+)[^"']*feed=calendar[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let feed: string
    try { feed = new URL(m[1].replace(/&amp;/g, '&'), `${url.origin}/iCalendar.aspx`).href } catch { continue }
    const name = m[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || `Calendar ${m[2]}`
    categories.set(feed, name)
  }
  // "Event Calendar (No Meetings)" is not a meeting calendar.
  const isMeetings = (name: string) => MEETING_WORDS.test(name.replace(/\(?no meetings\)?/i, ''))
  const skipped = [...categories].filter(([, name]) => isMeetings(name)).map(([, name]) => name)
  if (skipped.length) notes.push(`Left out ${skipped.length} meeting calendar${skipped.length > 1 ? 's' : ''} (${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''}).`)
  const likely = /event|calendar|community|recreation|library|arts|culture|music/i
  const feeds = [...categories]
    .filter(([, name]) => !isMeetings(name))
    .sort((a, b) => Number(likely.test(b[1])) - Number(likely.test(a[1])))
    .slice(0, 12)
  const results = await Promise.all(feeds.map(async ([feed, name]): Promise<DetectOption | null> => {
    const option = await tryFeed(feed)
    if (!option) return null
    const orgWords = opts.orgName ? nameWords(opts.orgName, opts.town) : new Set<string>()
    const matchesOrg = [...nameWords(name, opts.town)].some(w => orgWords.has(w))
    return { ...option, label: `City calendar feed — ${name}`, matchesOrg }
  }))
  return results.filter((o): o is DetectOption => !!o && (o.upcoming || 0) > 0)
}

// ── WordPress, Squarespace, page data ────────────────────────────────────────

async function findTribe(pageUrl: string): Promise<DetectOption | null> {
  const api = tribeApiUrl(pageUrl)
  if (!api) return null
  const read = await readTribe(api, 1)
  if (!read.ok) return null
  return {
    method: 'tribe',
    url: api,
    label: LABEL.tribe,
    upcoming: read.total,
    sample: read.events.slice(0, 3).map(e => ({ title: e.title, date: e.date })),
  }
}

async function findSquarespace(pageUrl: string, html: string): Promise<DetectOption | null> {
  const listUrl = await findSquarespaceEventList(pageUrl, html)
  if (!listUrl) return null
  const page = listUrl === pageUrl ? { ok: true as const, text: html } : await fetchSource(listUrl, 10000)
  if (!page.ok) return null
  const events = parseSquarespaceEvents(page.text, listUrl)
  return {
    method: 'squarespace',
    url: listUrl,
    label: LABEL.squarespace,
    upcoming: events.length,
    sample: events.slice(0, 3).map(e => ({ title: e.summary, date: e.dateStr })),
  }
}

/**
 * BiblioCommons library calendars: the address itself (marinlibrary.bibliocommons.com/v2/events
 * ?locations=MN — the branch filter is kept), or a library site linking to its events there.
 */
async function findBiblioCommons(pageUrl: string, htmls: string[]): Promise<DetectOption | null> {
  let url = parseBiblioCommons(pageUrl) ? pageUrl : null
  if (!url) {
    const link = htmls.map(h => h.match(/https?:\/\/[a-z0-9-]+\.bibliocommons\.com\/(?:v2\/)?events[^"'\s<>]*/i)?.[0]).find(Boolean)
    if (link) url = link.replace(/&amp;/g, '&')
  }
  if (!url) return null
  const read = await readBiblioCommons(url)
  if (!read.ok) return null
  return {
    method: 'bibliocommons',
    url,
    label: LABEL.bibliocommons,
    upcoming: read.events.length,
    sample: read.events.slice(0, 3).map(e => ({ title: e.title, date: e.date })),
  }
}

/** Revize sites name their "webspace" in page links (e.g. the staff login); the calendar data comes from it. */
async function findRevize(pageUrl: string, htmls: string[]): Promise<DetectOption | null> {
  const html = htmls.find(h => /revize/i.test(h) && /webspace=/i.test(h))
  if (!html) return null
  const webspace = html.match(/webspace=([A-Za-z0-9_-]+)/i)?.[1]
  if (!webspace) return null
  const builder = html.match(/\/\/((?:builder|cms)\d*\.revize\.com)/i)?.[1] || 'builder1.revize.com'
  const dataUrl = revizeDataUrl(pageUrl, webspace, builder)
  if (!dataUrl) return null
  const read = await readRevize(dataUrl)
  if (!read.ok) return null
  return {
    method: 'revize',
    url: dataUrl,
    label: LABEL.revize,
    upcoming: read.events.length,
    sample: read.events.slice(0, 3).map(e => ({ title: e.title, date: e.date })),
  }
}

function jsonLdOption(html: string, pageUrl: string): DetectOption | null {
  const events = readJsonLd(html, pageUrl)
  if (!events.length) return null
  return {
    method: 'jsonld',
    url: pageUrl,
    label: LABEL.jsonld,
    upcoming: events.length,
    sample: events.slice(0, 3).map(e => ({ title: e.title, date: e.date })),
  }
}

export function methodLabel(method: string): string {
  return LABEL[method as DetectMethod] || method
}

// ── "No events found": say what Townstir actually got (Dec 17) ───────────────
// A site that blocks automated visitors shows a "checking your browser" screen
// instead of its calendar (Book Passage). Saying so tells a blocked site apart
// from one that really lists nothing.
export const BLOCK_PAGE = /just a moment|checking your browser|verify(ing)? you are (a )?human|attention required|access denied|are you a robot|captcha|cloudflare|ddos protection|request blocked|forbidden/i

export function whatPageShowed(html: string): string {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim()
  const text = visibleText(html)
  const shown = (title || text.slice(0, 80)).slice(0, 80)
  if (!text && !title) return 'The site sent back an empty page, even in a browser. It may be blocking automated visitors — Townstir can’t read it.'
  if (BLOCK_PAGE.test(title) || BLOCK_PAGE.test(text.slice(0, 600))) {
    return `The site showed “${shown}” instead of its calendar — it blocks automated visitors, so Townstir can’t read it. Don’t add it.`
  }
  return `No event dates on this page, even after loading it in a browser. The page Townstir got: “${shown}”. Open it yourself: if it lists none, Hide it; if it does, Townstir can’t read this page’s events yet.`
}

