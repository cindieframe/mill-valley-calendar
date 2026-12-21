import { isSkippedSection } from './skipTitles'
import { decodeEntities } from './htmlText'
import { createHash } from 'crypto'
import { supabaseAdmin as supabase } from './supabaseAdmin'

// Downloads an organization's events page and splits it into sections, so the
// automatic checks can tell what changed since last time and send only that to
// the AI (project doc "Plan — one Sources page", part 3). Server-only.
//
// Sections follow the page's own structure (headings, list items, articles, table
// rows), not fixed-size chunks, so adding one event changes one section and leaves
// the hashes of the others alone.

const TOWNSTIR_UA = 'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

/** Most page text sent to the AI in one request (same limit as before part 3). */
export const MAX_PAGE_CHARS = 60000

export type PageFetch =
  | { ok: true; html: string; via: 'direct' | 'browserless' }
  | { ok: false; problem: string }

/**
 * Direct download (as Townstir, then as a regular browser for sites that refuse
 * bots); a real browser (Browserless) when that fails, the page is nearly empty,
 * or it shows no event dates at all — many calendars (Revize, BiblioCommons, Wix)
 * load their events with JavaScript after the menus and footer arrive.
 * preferBrowser: the last read of this page needed the browser — go straight there.
 * datesExpected: false for pages that aren't calendars (a restaurant's menu): the
 * browser is used only when the download is nearly empty (Dec 21, 2026).
 * Browserless is used only for such pages (its free monthly allowance); no AI cost.
 */
export async function readPage(url: string, opts: { preferBrowser?: boolean; datesExpected?: boolean } = {}): Promise<PageFetch> {
  const datesExpected = opts.datesExpected !== false
  if (opts.preferBrowser) {
    const rendered = await renderInBrowser(url)
    if (rendered) return { ok: true, html: rendered, via: 'browserless' }
  }

  let html = ''
  let problem = ''
  for (const userAgent of [TOWNSTIR_UA, BROWSER_UA]) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml' },
        signal: AbortSignal.timeout(20000),
      })
      if (res.ok) { html = await res.text(); break }
      problem = `the site answered ${res.status}`
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      problem = name === 'TimeoutError' || name === 'AbortError'
        ? 'the site took too long to respond'
        : 'the site refused the connection'
    }
  }

  const visible = stripTags(cleanHtml(html))
  if (visible.length >= 200 && (!datesExpected || hasEventDates(visible))) return { ok: true, html, via: 'direct' }

  if (!opts.preferBrowser) {
    console.log(`Direct fetch ${problem || (visible.length < 200 ? 'returned little content' : 'shows no event dates')} — trying a browser for:`, url)
    const rendered = await renderInBrowser(url)
    // Keep the browser's copy when it shows dates, or when the download had almost nothing.
    if (rendered && (hasEventDates(stripTags(cleanHtml(rendered))) || visible.length < 200)) {
      return { ok: true, html: rendered, via: 'browserless' }
    }
  }

  if (html.length >= 100) return { ok: true, html, via: 'direct' }
  return {
    ok: false,
    problem: `Could not read that page${problem ? ` (${problem})` : ''}. Check the address opens in your browser; if it does, the site may be blocking automated readers.`,
  }
}

/** The page after its JavaScript has run (Browserless), or null. */
async function renderInBrowser(url: string): Promise<string | null> {
  if (!process.env.BROWSERLESS_API_KEY) return null
  try {
    const res = await fetch(`https://production-sfo.browserless.io/content?token=${process.env.BROWSERLESS_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, waitForTimeout: 6000 }),
      signal: AbortSignal.timeout(60000),
    })
    if (!res.ok) return null
    const rendered = await res.text()
    return rendered.length >= 100 ? rendered : null
  } catch (err) {
    console.error('Browserless failed:', err)
    return null
  }
}

// "Dec 19", "December 19", "19 Dec", "12/19" — a calendar or events list shows these.
const DATE_LIKE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b/gi

/** Distinct date-like phrases in visible text. */
export function countEventDates(text: string): number {
  return new Set((text.match(DATE_LIKE) || []).map(d => d.toLowerCase().replace(/\s+/g, ' '))).size
}

export function hasEventDates(text: string): boolean {
  return countEventDates(text) > 0
}

/** Visible text of a page (scripts, styles and tags removed). */
export function visibleText(html: string): string {
  return stripTags(cleanHtml(html))
}

// ── Sections ─────────────────────────────────────────────────────────────────

export type Section = { text: string; hash: string; images: string[] }

/** Scripts, styles, drawings and comments never count as page content. */
function cleanHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}


function imagesIn(html: string): string[] {
  const found = [
    ...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi),
    ...html.matchAll(/<img[^>]+data-src=["']([^"']+)["']/gi),
    ...html.matchAll(/<img[^>]+srcset=["']([^"'\s,]+)/gi),
    ...html.matchAll(/background-image:\s*url\(["']?(https?:[^"')]+)["']?\)/gi),
    ...html.matchAll(/data-image=["']([^"']+)["']/gi),
    ...html.matchAll(/data-bg=["']([^"']+)["']/gi),
  ].map(m => m[1])
  return [...new Set(found)].filter(src =>
    src.startsWith('http') && !/logo|icon|avatar|favicon/i.test(src))
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

// Where a new section starts: block elements that usually hold one event or one
// heading, and page furniture (header, nav, footer) so a changed footer year or
// menu never marks an event as changed. Splitting only — nothing is dropped
// (CivicPlus pages wrap everything in one <form>).
const SECTION_START = /(?=<\/?(?:h[1-6]|article|li|tr|section|hr|dt|header|footer|nav|aside|main|ul|ol|table)\b)/i
const TINY = 40          // shorter pieces (a lone date, "Read more") join the next one
const LARGE = 4000       // longer pieces are split at paragraph/div breaks

/** The page's visible text as sections, in page order. */
export function pageSections(html: string): Section[] {
  const pieces = cleanHtml(html).split(SECTION_START)
  const out: Section[] = []
  let carryText = ''
  let carryImages: string[] = []

  const push = (text: string, images: string[]) => {
    const t = text.replace(/\s+/g, ' ').trim()
    if (!t) return
    out.push({ text: t, hash: hashText(t), images })
  }

  for (const piece of pieces) {
    const text = stripTags(piece)
    const images = imagesIn(piece)
    if (!text) { carryImages = carryImages.concat(images); continue }

    const combined = carryText ? `${carryText} ${text}` : text
    const combinedImages = carryImages.concat(images)
    if (combined.length < TINY) { carryText = combined; carryImages = combinedImages; continue }
    carryText = ''
    carryImages = []

    if (combined.length <= LARGE) { push(combined, combinedImages); continue }
    // A long block (one big <div> of events): split at its paragraph/div/line breaks.
    let buffer = ''
    for (const part of piece.split(/(?=<(?:p|div|br)\b)/i).map(stripTags).filter(Boolean)) {
      if (buffer && buffer.length + part.length > LARGE) { push(buffer, []); buffer = '' }
      buffer = buffer ? `${buffer} ${part}` : part
    }
    if (buffer) push(buffer, [])
    if (out.length) out[out.length - 1].images = combinedImages
  }
  if (carryText) push(carryText, carryImages)
  return out
}

// Text that could be (part of) an event listing: a date, weekday, time, or a cancellation.
const EVENTISH = new RegExp([
  String.raw`\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b`,
  String.raw`\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b`,
  String.raw`\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?s?\b`,
  String.raw`\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b`,
  String.raw`\b\d{4}-\d{2}-\d{2}\b`,
  String.raw`\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)`,
  String.raw`\b(?:noon|midnight|tonight|tomorrow)\b`,
  String.raw`\b(?:cancel+ed|postponed|rescheduled|sold out)\b`,
].join('|'), 'i')

export function looksLikeEventText(text: string): boolean {
  return EVENTISH.test(text)
}

export type PageSelection = {
  /** full: first read or most of the page changed. changed: only new sections. none: nothing event-like changed. */
  mode: 'full' | 'changed' | 'none'
  text: string
  images: string[]
  /** Sections the AI will see (or that hold no events): saved as "seen" once the read succeeds. */
  commitHashes: string[]
  changedCount: number
}

/**
 * Chooses what to send the AI, given the section hashes saved after the last
 * successful read (null = never read).
 */
export function selectForExtraction(allSections: Section[], previous: string[] | null, opts: { force?: boolean; skipKeys?: string[] } = {}): PageSelection {
  const all = allSections.map(s => s.hash)
  // Sections that are only a listing Townstir already rejected from this source
  // (app/lib/skipTitles.ts) are never sent: counted as seen, no AI cost.
  const sections = opts.skipKeys?.length ? allSections.filter(s => !isSkippedSection(s.text, opts.skipKeys!)) : allSections
  const seen = new Set(previous || [])
  const changed = sections.map((s, i) => ({ s, i })).filter(({ s }) => !seen.has(s.hash))
  const changedChars = changed.reduce((n, { s }) => n + s.text.length, 0)
  const totalChars = sections.reduce((n, s) => n + s.text.length, 0) || 1

  if (opts.force || previous == null || changedChars / totalChars > 0.5) {
    if (!sections.length) return { mode: 'none', text: '', images: [], commitHashes: all, changedCount: changed.length }
    const joined = joinSections(sections)
    const sent = new Set(joined.commitHashes)
    const kept = new Set(sections.map(s => s.hash))
    // Seen = what was sent plus the skipped listings.
    return { mode: 'full', ...joined, commitHashes: all.filter(h => sent.has(h) || !kept.has(h)), changedCount: changed.length }
  }

  // Changed sections that could hold events, each with the section before it for
  // context (e.g. the month or date heading above a new listing).
  const wanted = new Set<number>()
  for (const { s, i } of changed) {
    if (!looksLikeEventText(s.text)) continue
    if (i > 0) wanted.add(i - 1)
    wanted.add(i)
  }
  if (wanted.size === 0) {
    // Nothing event-like changed (a footer year, a rotating quote): no AI needed.
    return { mode: 'none', text: '', images: [], commitHashes: all, changedCount: changed.length }
  }
  const picked = sections.filter((_, i) => wanted.has(i))
  const joined = joinSections(picked)
  // Seen = everything except changed sections that didn't fit in the request.
  const sent = new Set(joined.commitHashes)
  const kept = new Map(sections.map(s => [s.hash, s]))
  const commitHashes = all.filter(h => seen.has(h) || sent.has(h) || !kept.has(h) ||
    !looksLikeEventText(kept.get(h)!.text))
  return { mode: 'changed', text: joined.text, images: joined.images, commitHashes, changedCount: changed.length }
}

function joinSections(sections: Section[]): { text: string; images: string[]; commitHashes: string[] } {
  const lines: string[] = []
  const images: string[] = []
  const commitHashes: string[] = []
  let length = 0
  for (const s of sections) {
    if (length + s.text.length + 1 > MAX_PAGE_CHARS) break
    lines.push(s.text)
    length += s.text.length + 1
    commitHashes.push(s.hash)
    for (const img of s.images) if (!images.includes(img)) images.push(img)
  }
  return { text: lines.join('\n'), images: images.slice(0, 20), commitHashes }
}

// ── Saved page state (source_pages) ──────────────────────────────────────────

export async function loadPageHashes(sourceId: number, url: string): Promise<string[] | null> {
  return (await loadPageState(sourceId, url)).hashes
}

/** What the last successful read saw, and whether it needed the browser. */
export async function loadPageState(sourceId: number, url: string): Promise<{ hashes: string[] | null; via: string | null }> {
  const { data } = await supabase
    .from('source_pages')
    .select('section_hashes, fetched_via')
    .eq('source_id', sourceId)
    .eq('url', url)
    .maybeSingle()
  return { hashes: (data?.section_hashes as string[] | null) ?? null, via: data?.fetched_via ?? null }
}

/** Records what a successful read saw, so the next check compares against it. */
export async function savePageState(p: { sourceId: number; url: string; hashes: string[]; via: 'direct' | 'browserless'; changed: boolean }) {
  const now = new Date().toISOString()
  const row: Record<string, unknown> = {
    source_id: p.sourceId,
    url: p.url,
    section_hashes: p.hashes,
    content_hash: hashText(p.hashes.join(',')),
    last_fetched_at: now,
    fetched_via: p.via,
  }
  if (p.changed) row.last_changed_at = now
  const { error } = await supabase.from('source_pages').upsert(row, { onConflict: 'source_id,url' })
  if (error) console.warn('source_pages save failed:', error.message)
}
