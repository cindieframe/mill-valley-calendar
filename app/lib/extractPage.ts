import Anthropic from '@anthropic-ai/sdk'
import { findVenueAddress } from './venueLookup'
import { loadSkipTitles } from './skipTitles'
import { cleanTitle } from './htmlText'
import { supabaseAdmin as supabase } from './supabaseAdmin'
import { shouldAutoReject, AUTO_REJECT_NOTE, cleanKind, isNotSpecial, notSpecialNote, kindPromptGuide } from './moderation'
import { findSquarespaceEventList } from './squarespace'
import { importFeed } from './importFeed'
import { categoryPromptGuide, cleanCategories, cleanTags, finalize, categorizeEvent } from './categorize'
import { createMatcher, changesFromSource, readCancellation, type Snapshot } from './eventMatch'
import { decideNewEvent, isSourceTrusted, loadTownDirectory } from './approval'
import { splitVenue } from './eventPlace'
import { resolveHost } from './eventHost'
import { readPage, pageSections, selectForExtraction, savePageState, loadPageHashes } from './pageReader'
import { logAiUsage } from './aiUsage'
import { todayPT } from './dates'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
})

async function detectIcalFeed(url: string): Promise<string | null> {
  const base = new URL(url)
  const origin = base.origin
  const pathname = base.pathname.replace(/\/$/, '')

  const candidates = [
    `${origin}/events/?ical=1`,
    `${origin}${pathname}/?ical=1`,
    `${origin}/events/feed/ical`,
    `${origin}/calendar.ics`,
    `${origin}/events.ics`,
    `${origin}/feed.ics`,
    `${origin}${pathname}.ics`,
  ]

  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)' },
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) continue
      const text = await res.text()
      if (text.includes('BEGIN:VCALENDAR') && text.includes('BEGIN:VEVENT')) {
        return candidate
      }
    } catch {
      continue
    }
  }

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)' },
      signal: AbortSignal.timeout(10000),
    })
    if (res.ok) {
      const html = await res.text()
      const icsMatch = html.match(/["'](https?:\/\/[^"']+\.ics[^"']*?)["']/i)
      const webcalMatch = html.match(/["'](webcal:\/\/[^"']+?)["']/i)
      const feedUrl = icsMatch?.[1] || webcalMatch?.[1]?.replace('webcal://', 'https://')
      if (feedUrl) {
        const check = await fetch(feedUrl, { signal: AbortSignal.timeout(5000) })
        const text = await check.text()
        if (text.includes('BEGIN:VCALENDAR')) return feedUrl
      }
    }
  } catch {
    // ignore
  }

  return null
}

// Fetch og:image from an event's own page — works for SimpleTix, Eventbrite, and most ticketing platforms
async function fetchOgImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)' },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return null
    const html = await res.text()
    const match =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
    return match?.[1] || null
  } catch {
    return null
  }
}


export type PageResult = { status: number; body: any }

function respond(body: any, init?: { status?: number }): PageResult {
  return { status: init?.status ?? 200, body }
}

// Reads ONE web page for events: an iCal feed linked from it, a Squarespace
// events list (connected for auto-sync), or AI extraction of the page text.
// No auth here — api/extract-events checks the caller first.
// sourceId: the `sources` row (event_sources links + same-source matching).
// saveInOrder: when several pages of one source are read in parallel, saving is
// done one page at a time so an event found on two pages is saved once.
export async function extractFromPage(params: {
  websiteUrl: string
  organization: string
  isAggregator: boolean
  town: string
  sourceId?: number | null
  saveInOrder?: <T>(fn: () => Promise<T>) => Promise<T>
}): Promise<PageResult> {
  const { websiteUrl, organization, isAggregator, town } = params
  const sourceId = params.sourceId ?? null
  const saveInOrder = params.saveInOrder ?? (<T,>(fn: () => Promise<T>) => fn())
  try {
    // Step 1 — the page links a calendar feed: connect it for automatic sync
    // (same as a feed added on the iCal tab) instead of a one-off copy.
    const detectedFeed = await detectIcalFeed(websiteUrl)
    if (detectedFeed) {
      const { body: data } = await importFeed({ feedUrl: detectedFeed, organization, town })
      if (!data.error) {
        const alreadyHave = (data.skipped || 0) + (data.updated || 0)
        return respond({
          success: true,
          imported: data.imported,
          skipped: alreadyHave,
          total: data.total,
          results: data.results || [],
          errors: [],
          feedDetected: detectedFeed,
          message: `✅ Calendar feed found — connected for automatic sync. Imported ${data.imported} new events (${alreadyHave} already on Townstir).`,
        })
      }
      // If the feed import failed, fall through to the other methods
    }

    // Step 1.5 — Squarespace events page: connect it as an auto-synced source.
    // The iCal import route reads Squarespace event pages directly and registers
    // the page in ical_feeds, so the 6-hour sync keeps it current from now on.
    const squarespaceUrl = await findSquarespaceEventList(websiteUrl)
    if (squarespaceUrl) {
      const { body: data } = await importFeed({ feedUrl: squarespaceUrl, organization, town })
      if (!data.error) {
        const alreadyHave = (data.skipped || 0) + (data.updated || 0)
        return respond({
          success: true,
          imported: data.imported,
          skipped: alreadyHave,
          total: data.total,
          results: data.results || [],
          errors: [],
          feedDetected: squarespaceUrl,
          message: `✅ Squarespace events page found — connected for automatic sync. Imported ${data.imported} new events (${alreadyHave} already on Townstir).`,
        })
      }
      // If the import failed, fall through to AI extraction
    }

    // Step 2 — no feed found: read the page with AI (the whole page; the
    // automatic checks in app/lib/autoChecks.ts send only what changed).
    const page = await readPage(websiteUrl)
    if (!page.ok) return respond({ error: page.problem }, { status: 400 })
    const sections = pageSections(page.html)
    const skipKeys = (await loadSkipTitles(sourceId ?? null)).keys
    const selection = selectForExtraction(sections, null, { force: true, skipKeys })
    if (!selection.text) {
      return respond({ error: 'That page has no readable text. Check the address opens in your browser.' }, { status: 400 })
    }

    const prompt = buildExtractionPrompt({ websiteUrl, organization, isAggregator, town, pageText: selection.text, images: selection.images, partial: false })

    // Busy pages (theaters, venues) can list 50+ events; at the old 4,000-token
    // cap the JSON was cut off mid-list and the whole result was thrown away.
    const aiResponse = await anthropic.messages.create({
      model: EXTRACT_MODEL,
      max_tokens: EXTRACT_MAX_TOKENS,
      messages: [{ role: 'user', content: prompt }],
    })
    await logAiUsage({ purpose: 'extract', model: EXTRACT_MODEL, usage: aiResponse.usage, sourceId })

    const rawText = aiResponse.content[0]?.type === 'text' ? aiResponse.content[0].text : ''
    const parsed = parseEventsJson(rawText)
    if (!parsed) {
      console.error('Extract: unparseable AI output', websiteUrl, aiResponse.stop_reason === 'max_tokens' ? '(cut off)' : '', rawText.slice(0, 500))
      return respond({
        error: 'Claude could not parse the page into events. Try a more specific events page URL (e.g. /events or /calendar).',
      }, { status: 422 })
    }
    if (aiResponse.stop_reason === 'max_tokens' || parsed.truncated) parsed.errors.push(cutOffNote(parsed.events.length))

    // The next automatic check compares against this read. "Changed" only if
    // event-like text differs from the last read (keeps the quiet-page timer honest).
    if (sourceId != null) {
      const previous = await loadPageHashes(sourceId, websiteUrl)
      const changed = selectForExtraction(sections, previous, { skipKeys }).mode !== 'none'
      await savePageState({ sourceId, url: websiteUrl, hashes: selection.commitHashes, via: page.via, changed })
    }

    if (!parsed.events.length) {
      return respond({
        imported: 0, skipped: 0, total: 0, results: [],
        errors: parsed.errors || [],
        message: 'No upcoming events found on that page. Try linking directly to the events or calendar page.',
      })
    }
    const saved = await saveInOrder(() => saveExtractedEvents({ events: parsed.events, websiteUrl, organization, isAggregator, town, sourceId }))
    return respond({ success: true, ...saved, total: parsed.events.length, errors: parsed.errors || [] })

  } catch (error) {
    console.error('Extract page error:', websiteUrl, error)
    return respond({ error: 'Something went wrong reading this page.' }, { status: 500 })
  }
}

// ── Shared by Check now (extractFromPage) and the automatic checks (autoChecks.ts) ──

export const EXTRACT_MODEL = 'claude-sonnet-4-6'
export const EXTRACT_MAX_TOKENS = 12000

// Automatic checks send only the sections that changed since the last read.
const PARTIAL_NOTE = `NOTE: The page text below is ONLY the parts of the page that changed since it was last read, each with the part just before it for context — not the whole page. Extract the events in it. If an event's date can't be determined from this text, skip it and say so in errors.

`

export function buildExtractionPrompt(p: {
  websiteUrl: string
  organization: string
  isAggregator: boolean
  town: string
  pageText: string
  images: string[]
  partial: boolean
}): string {
  const { websiteUrl, organization, isAggregator, town, pageText, partial } = p
  const today = todayPT()
  const imageContext = p.images.length ? `\nAVAILABLE IMAGE URLS:\n${p.images.join('\n')}` : ''
  const aggregatorInstructions = isAggregator ? `
IMPORTANT: "${organization}" is an event aggregator, not an event organizer. For each event, try to identify the actual organization hosting the event (e.g. the theater, school, nonprofit, or business running it). Put the real organizer name in the "extracted_organizer" field. If you cannot determine the real organizer, leave "extracted_organizer" as null.
` : ''

  const aggregatorField = isAggregator ? `
    "extracted_organizer": "Name of the actual organizing org, or null if unknown",` : ''

  const prompt = `You are extracting upcoming community events from a website for a local calendar in ${town}, CA.

Today's date is ${today}. Extract ONLY upcoming events (today or future). Ignore past events.

WEBSITE URL: ${websiteUrl}
ORGANIZATION: ${organization}
${aggregatorInstructions}
${partial ? PARTIAL_NOTE : ''}PAGE TEXT:
${pageText}${imageContext}

Extract every event you can find. For each event return a JSON object.

Also assign categories and tags to each event.
${categoryPromptGuide()}

Also give each event a "kind".
${kindPromptGuide()}

Return ONLY valid JSON, no markdown, no explanation. Use this exact shape:
{
"events": [
  {
    "title": "Event name",
    "date": "YYYY-MM-DD",
    "time": "7:00 PM",
    "location": "Venue name or address, or null",
    "city": "City or town the event is in, e.g. \"San Rafael\" — from the page, or from where the venue is well known to be (Marin Center is in San Rafael). null if unsure.",
    "description": "1 short sentence, or null",
    "website": "Direct URL to the individual event or ticket page (e.g. SimpleTix, Eventbrite, etc) — NOT the main calendar page. Look for buy ticket links or event detail links. null if not found.",
    "category": "outdoors,arts",
    "tags": "free,family",
    "image_url": "https://... or null",
    "cost": "e.g. $30 ADV / $35 DOS, or Free, or null if unknown",
    "cancelled": false,
    "kind": "event",${aggregatorField}
  }
],
"errors": ["reason if any events were skipped or uncertain"]
}

Rules:
- date must be YYYY-MM-DD format
- time should be human-readable like "7:00 PM" or "All day" or null if unknown
- If a date is ambiguous or you cannot determine the year, skip that event and note it in errors
- If you find no upcoming events, return an empty events array
- For image_url: match the event poster or image to the correct event using the AVAILABLE IMAGE URLS list. Prefer images that contain the artist/event name in the URL. Do not reuse the same image for multiple events.
- For cost: extract the ticket price or admission cost exactly as shown on the page (e.g. "$30 ADV / $35 DOS"). If free, use "Free". If unknown, use null.
- cancelled: true if the page says this event is cancelled or postponed; keep the title without the word "Cancelled".
- List each event once, even if the page shows it in more than one place (e.g. a featured box and the full list).`
  return prompt
}

export function cutOffNote(count: number): string {
  return `This page lists more events than could be read in one pass — imported the first ${count}. Use a more specific page (e.g. a specials or month view) to get the rest.`
}

export type SaveResult = { imported: number; skipped: number; updated: number; results: any[] }

/**
 * Saves the events the AI found on one page: matches events already on Townstir
 * (same source, even reworded), updates time/cancellation, inserts the rest with
 * the approval rules. Callers that read several pages of one source in parallel
 * must run this one page at a time (saveInOrder).
 */
export async function saveExtractedEvents(p: {
  events: any[]
  websiteUrl: string
  organization: string
  isAggregator: boolean
  town: string
  sourceId: number | null
  /** Read by AI from a page (default). Published event data (WordPress, Revize, library calendars) passes false. */
  aiRead?: boolean
}): Promise<SaveResult> {
  const { websiteUrl, organization, isAggregator, town, sourceId } = p
  const aiRead = p.aiRead !== false
  const parsed = { events: p.events }
  const today = todayPT()
  let imported = 0
  let skipped = 0
  let updated = 0
  const results: any[] = []

    // Loaded inside the ordered step, so it sees what earlier pages of this source saved.
    const matcher = await createMatcher({ sourceId, town, dates: parsed.events.map((e: any) => e.date), uids: [] })
    // AI-read pages start untrusted (always reviewed); the rules still move events
    // whose address is in another town and note why each one is held.
    const [trusted, directory, skip] = await Promise.all([isSourceTrusted(sourceId), loadTownDirectory(), loadSkipTitles(sourceId)])
    for (const ev of parsed.events) {
      if (ev.title) ev.title = cleanTitle(ev.title)
      if (!ev.date || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) { skipped++; continue }
      if (ev.date < today) { skipped++; continue }
      if (!ev.title) { skipped++; continue }

      const cancel = readCancellation(ev.title, ev.description)
      const title = cancel.title
      const isCancelled = ev.cancelled === true || cancel.cancelled
      const snapshot: Snapshot = { title, date: ev.date, time: ev.time || null, end_time: null, description: ev.description || null }

      // Venue name and street address, split and tidied (app/lib/eventPlace.ts).
      const place = splitVenue(ev.location, ev.address)

      // Already on Townstir? (this source — even reworded — or another source's identical listing)
      const existing = matcher.match({ title, date: ev.date, time: ev.time || null, ...place })
      if (existing) {
        const change = changesFromSource(existing, { ...snapshot, cancelled: isCancelled }, ['time'])
        if (change.cancelled_at && existing.status === 'pending') Object.assign(change, { status: 'rejected', rejected_note: 'Cancelled by the organizer.' })
        if (Object.keys(change).length > 0) {
          const { error } = await supabase.from('events').update(change).eq('id', existing.id)
          if (!error) updated++
        }
        const { snapshot: _prev, matchedBy: _by, ...row } = existing
        matcher.record({ ...row, ...(change as object) } as typeof row, null, snapshot)
        skipped++
        continue
      }
      if (isCancelled) { skipped++; continue }
      // A listing this source had rejected before: not saved again, no AI call.
      if (skip.has(title)) { skipped++; continue }

      if (shouldAutoReject(title)) {
        const { data: rejected } = await supabase.from('events').insert([{
          title,
          date: ev.date,
          time: ev.time || null,
          location: place.location,
          address: place.address,
          organization: organization,
          category: 'gov',
          tags: '',
          description: ev.description || '',
          website: ev.website || websiteUrl,
          status: 'rejected',
          rejected_note: AUTO_REJECT_NOTE,
          town,
        }]).select('id').single()
        // Linked, so the next read matches it instead of adding another rejected copy.
        if (rejected) matcher.record(newRow(rejected.id, 'rejected'), null, snapshot)
        skipped++
        continue
      }

      let imageUrl = ev.image_url || null
      if (!imageUrl && ev.website && ev.website.startsWith('http')) {
        imageUrl = await fetchOgImage(ev.website)
      }

      // Aggregators: credit the real host (the AI reader names it; WordPress gives its
      // organizer); the aggregator is kept as listed_by.
      const host = isAggregator
        ? await resolveHost({ title, description: ev.description, ...place, organizer: ev.extracted_organizer || ev.organizer, listedBy: organization, sourceId, town })
        : null
      const eventOrg = host || organization

      // AI-read events come with categories; WordPress / page-data events don't (small Haiku call).
      const tagged = ev.category == null
        ? await categorizeEvent({ title, description: ev.description || '', organization: eventOrg, location: place.location || place.address, town })
        : finalize(cleanCategories(ev.category), cleanTags(ev.tags), `${title} ${ev.description || ''}`, title)
      // A venue named without a town (One Tam's "Hal Brown Park at Creekside"): look it up once.
      const lookedUp = await findVenueAddress(directory, { ...place, city: ev.city })
      if (lookedUp && !place.address) place.address = lookedUp
      const decision = decideNewEvent({
        trusted, title, time: ev.time || null, address: place.address, location: place.location, city: ev.city, lookedUp, town, directory,
        allDayFromAi: aiRead,
        possibleDuplicateOf: matcher.likelyDuplicate({ title, date: ev.date, time: ev.time || null, ...place }),
      })
      // Special public events only: ongoing classes and club meetings are stored once as
      // rejected (so later reads match them instead of adding them again).
      const kind = cleanKind(ev.kind ?? ('kind' in tagged ? tagged.kind : 'event'))
      const notSpecial = isNotSpecial(kind)

      const { data: inserted, error } = await supabase.from('events').insert([{
        title,
        date: ev.date,
        time: ev.time || null,
        location: place.location,
        address: withCity(place.address, ev.city, place.location),
        organization: eventOrg,
        listed_by: host ? organization : null,
        category: tagged.categories,
        tags: tagged.tags,
        description: ev.description || '',
        website: ev.website || websiteUrl,
        image_url: imageUrl,
        cost: ev.cost || null,
        status: notSpecial ? 'rejected' : decision.status,
        review_reason: notSpecial ? null : decision.review_reason,
        rejected_note: notSpecial ? notSpecialNote(kind) : null,
        is_aggregator: isAggregator,
        extracted_organizer: host,
        town: decision.town,
      }]).select('id').single()

      if (!error && inserted && notSpecial) {
        matcher.record(newRow(inserted.id, 'rejected'), null, snapshot)
        skipped++
      } else if (!error && inserted) {
        imported++
        results.push({ title, date: ev.date, time: ev.time, categories: tagged.categories, tags: tagged.tags })
        matcher.record(newRow(inserted.id, decision.status), null, snapshot)
      } else {
        skipped++
      }

      // The just-saved event, for matching the rest of this run.
      function newRow(id: number, status: string) {
        return { id, title, date: ev.date, time: ev.time || null, end_time: null, description: ev.description || null,
          status, cancelled_at: null, ical_uid: null, feed_id: null, status_before_removal: null }
      }
    }
    await matcher.flush()
  return { imported, skipped, updated, results }
}

// Parses the AI's {"events": [...], "errors": [...]} reply. If the reply was
// cut off part-way through the list, keeps every event object that finished.
export function parseEventsJson(raw: string): { events: any[]; errors: string[]; truncated: boolean } | null {
  const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const start = text.indexOf('{')
  if (start === -1) return null
  const body = text.slice(start)

  try {
    const full = JSON.parse(body.slice(0, body.lastIndexOf('}') + 1))
    return { events: Array.isArray(full.events) ? full.events : [], errors: Array.isArray(full.errors) ? full.errors : [], truncated: false }
  } catch {
    // fall through to salvage
  }

  // Salvage: walk the events array and keep each complete {...} object.
  const arrayStart = body.search(/"events"\s*:\s*\[/)
  if (arrayStart === -1) return null
  const events: any[] = []
  let i = body.indexOf('[', arrayStart) + 1
  let depth = 0, objStart = -1, inString = false, escaped = false
  for (; i < body.length; i++) {
    const c = body[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{') { if (depth === 0) objStart = i; depth++ }
    else if (c === '}') {
      depth--
      if (depth === 0 && objStart !== -1) {
        try { events.push(JSON.parse(body.slice(objStart, i + 1))) } catch { /* skip a malformed one */ }
        objStart = -1
      }
    } else if (c === ']' && depth === 0) break
  }
  if (!events.length) return null
  return { events, errors: [], truncated: true }
}

/** "Marin Center" + "San Rafael" → "Marin Center, San Rafael, CA" (skips the city if the venue text already has it). */
/**
 * The address to store: the street address, with the town the AI read added when
 * the address doesn't already name it. With no street address, just "Town, CA"
 * (unless the venue name already says the town).
 */
function withCity(address: string, city: string | null | undefined, venue = ''): string {
  const addr = (address || '').trim()
  const c = (city || '').trim()
  if (!c) return addr
  if (addr) return addr.toLowerCase().includes(c.toLowerCase()) ? addr : `${addr}, ${c}, CA`
  return venue.toLowerCase().includes(c.toLowerCase()) ? '' : `${c}, CA`
}
