import Anthropic from '@anthropic-ai/sdk'
import { supabaseAdmin as supabase } from './supabaseAdmin'
import { shouldAutoReject, AUTO_REJECT_NOTE } from './moderation'
import { findSquarespaceEventList } from './squarespace'
import { importFeed } from './importFeed'
import { categoryPromptGuide, cleanCategories, cleanTags, finalize } from './categorize'
import { createMatcher, changesFromSource, readCancellation, type Snapshot } from './eventMatch'
import { decideNewEvent, isSourceTrusted, loadTownDirectory } from './approval'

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

    // Step 2 — no feed found, fall back to Claude extraction
    let pageText = ''
    let imageContext = ''
    try {
      let html = ''
      // Why the direct fetch failed, for the error message if every method fails.
      let fetchProblem = ''

      // 1. Direct fetch. Some sites (WordPress security plugins, Cloudflare)
      //    refuse bot user agents, so retry once as a regular browser.
      for (const userAgent of [
        'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      ]) {
        try {
          const res = await fetch(websiteUrl, {
            headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml' },
            signal: AbortSignal.timeout(20000),
          })
          if (res.ok) {
            html = await res.text()
            break
          }
          fetchProblem = `the site answered ${res.status}`
        } catch (err) {
          const name = err instanceof Error ? err.name : ''
          fetchProblem = name === 'TimeoutError' || name === 'AbortError'
            ? 'the site took too long to respond'
            : 'the site refused the connection'
        }
      }

      const strippedPreview = html
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()

      // 2. Real browser (Browserless) when the direct fetch failed OR returned a
      //    near-empty page (events loaded by JavaScript). Before, a failed direct
      //    fetch gave up without trying the browser.
      const looksEmpty = strippedPreview.length < 200

      if (looksEmpty && process.env.BROWSERLESS_API_KEY) {
        console.log(`Direct fetch ${fetchProblem || 'returned little content'} — trying Browserless for:`, websiteUrl)
        try {
          const contentRes = await fetch(
            `https://production-sfo.browserless.io/content?token=${process.env.BROWSERLESS_API_KEY}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                url: websiteUrl,
                waitForTimeout: 6000,
              }),
              signal: AbortSignal.timeout(60000),
            }
          )
          if (contentRes.ok) {
            html = await contentRes.text()
            console.log('Browserless /content succeeded, html length:', html.length)
          }
        } catch (bErr) {
          console.error('Browserless fallback failed:', bErr)
        }
      }

      if (!html || html.length < 100) {
        return respond({
          error: `Could not read that page${fetchProblem ? ` (${fetchProblem})` : ''}. Check the address opens in your browser; if it does, the site may be blocking automated readers.`,
        }, { status: 400 })
      }

      const imgMatches = [
        ...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi),
        ...html.matchAll(/<img[^>]+data-src=["']([^"']+)["']/gi),
        ...html.matchAll(/<img[^>]+srcset=["']([^"'\s,]+)/gi),
        ...html.matchAll(/background-image:\s*url\(["']?(https?:[^"')]+)["']?\)/gi),
        ...html.matchAll(/data-image=["']([^"']+)["']/gi),
        ...html.matchAll(/data-bg=["']([^"']+)["']/gi),
      ]

      const imageUrls = imgMatches
        .map(m => m[1])
        .filter(src => src.startsWith('http') && !src.includes('logo') && !src.includes('icon') && !src.includes('avatar') && !src.includes('favicon'))
        .slice(0, 20)

      imageContext = imageUrls.length ? `\nAVAILABLE IMAGE URLS:\n${imageUrls.join('\n')}` : ''
      pageText = html
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<svg[\s\S]*?<\/svg>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60000)
    } catch (err) {
      console.error('Read page failed:', websiteUrl, err)
      return respond({ error: `Could not read that page. Check the address opens in your browser.` }, { status: 400 })
    }

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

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
PAGE TEXT:
${pageText}${imageContext ?? ''}

Extract every event you can find. For each event return a JSON object.

Also assign categories and tags to each event.
${categoryPromptGuide()}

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
      "cancelled": false,${aggregatorField}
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

    // Busy pages (theaters, venues) can list 50+ events; at the old 4,000-token
    // cap the JSON was cut off mid-list and the whole result was thrown away.
    const aiResponse = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 12000,
      messages: [{ role: 'user', content: prompt }],
    })

    const rawText = aiResponse.content[0].type === 'text' ? aiResponse.content[0].text : ''
    const cutOff = aiResponse.stop_reason === 'max_tokens'

    const parsed = parseEventsJson(rawText)
    if (!parsed) {
      console.error('Extract: unparseable AI output', websiteUrl, cutOff ? '(cut off)' : '', rawText.slice(0, 500))
      return respond({
        error: 'Claude could not parse the page into events. Try a more specific events page URL (e.g. /events or /calendar).',
      }, { status: 422 })
    }
    if (cutOff || parsed.truncated) {
      parsed.errors.push(`This page lists more events than could be read in one pass — imported the first ${parsed.events.length}. Use a more specific page (e.g. a specials or month view) to get the rest.`)
    }

    if (!parsed.events || parsed.events.length === 0) {
      return respond({
        imported: 0, skipped: 0, total: 0, results: [],
        errors: parsed.errors || [],
        message: 'No upcoming events found on that page. Try linking directly to the events or calendar page.',
      })
    }

    let imported = 0
    let skipped = 0
    let updated = 0
    const results: any[] = []

    await saveInOrder(async () => {
      // Loaded inside the ordered step, so it sees what earlier pages of this source saved.
      const matcher = await createMatcher({ sourceId, town, dates: parsed.events.map((e: any) => e.date), uids: [] })
      // AI-read pages start untrusted (always reviewed); the rules still move events
      // whose address is in another town and note why each one is held.
      const [trusted, directory] = await Promise.all([isSourceTrusted(sourceId), loadTownDirectory()])
      for (const ev of parsed.events) {
        if (!ev.date || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) { skipped++; continue }
        if (ev.date < today) { skipped++; continue }
        if (!ev.title) { skipped++; continue }

        const cancel = readCancellation(ev.title, ev.description)
        const title = cancel.title
        const isCancelled = ev.cancelled === true || cancel.cancelled
        const snapshot: Snapshot = { title, date: ev.date, time: ev.time || null, end_time: null, description: ev.description || null }

        // Already on Townstir? (this source — even reworded — or another source's identical listing)
        const existing = matcher.match({ title, date: ev.date, time: ev.time || null })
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

        if (shouldAutoReject(title)) {
          const { data: rejected } = await supabase.from('events').insert([{
            title,
            date: ev.date,
            time: ev.time || null,
            location: ev.location || organization,
            address: ev.location || '',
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

        const tagged = finalize(cleanCategories(ev.category), cleanTags(ev.tags), `${title} ${ev.description || ''}`)
        const decision = decideNewEvent({
          trusted, title, time: ev.time || null, address: ev.location, location: ev.location, city: ev.city, town, directory,
          possibleDuplicateOf: matcher.likelyDuplicate({ title, date: ev.date, time: ev.time || null }),
        })

        const { data: inserted, error } = await supabase.from('events').insert([{
          title,
          date: ev.date,
          time: ev.time || null,
          location: ev.location || organization,
          address: withCity(ev.location, ev.city),
          organization: organization,
          category: tagged.categories,
          tags: tagged.tags,
          description: ev.description || '',
          website: ev.website || websiteUrl,
          image_url: imageUrl,
          cost: ev.cost || null,
          status: decision.status,
          review_reason: decision.review_reason,
          is_aggregator: isAggregator,
          extracted_organizer: isAggregator ? (ev.extracted_organizer || null) : null,
          town: decision.town,
        }]).select('id').single()

        if (!error && inserted) {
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
    })

    return respond({ success: true, imported, skipped, updated, total: parsed.events.length, results, errors: parsed.errors || [] })

  } catch (error) {
    console.error('Extract page error:', websiteUrl, error)
    return respond({ error: 'Something went wrong reading this page.' }, { status: 500 })
  }
}

// Parses the AI's {"events": [...], "errors": [...]} reply. If the reply was
// cut off part-way through the list, keeps every event object that finished.
function parseEventsJson(raw: string): { events: any[]; errors: string[]; truncated: boolean } | null {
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
function withCity(location: string | null | undefined, city: string | null | undefined): string {
  const loc = (location || '').trim()
  const c = (city || '').trim()
  if (!c || loc.toLowerCase().includes(c.toLowerCase())) return loc
  return loc ? `${loc}, ${c}, CA` : `${c}, CA`
}
