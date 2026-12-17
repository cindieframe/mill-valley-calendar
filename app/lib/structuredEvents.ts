import { fetchSource } from './fetchSource'
import { jsonLdEvents } from './eventDetails'
import { todayPT } from './dates'
import ICAL from 'ical.js'

// Events published as data, read without AI:
//   tribe  — WordPress "The Events Calendar" REST API (/wp-json/tribe/events/v1/events).
//            Reliable even with 0 events; includes venue, cost and image.
//   jsonld — schema.org Event data inside the page (<script type="application/ld+json">),
//            which many ticketing and venue sites publish for search engines.
//   revize — Revize calendar data (see readRevize below).
//   bibliocommons — BiblioCommons library event data (see readBiblioCommons below).
// All return events in the same shape the AI reader produces, so they are saved by
// saveExtractedEvents (extractPage.ts) with the same matching and approval rules.
// Server-only.

export type StructuredEvent = {
  title: string
  date: string            // YYYY-MM-DD, Pacific
  time: string | null     // "7:30 PM" | "All day" | null
  location: string | null
  city: string | null
  description: string | null
  website: string | null
  image_url: string | null
  cost: string | null
  cancelled: boolean
  organizer?: string | null   // who puts it on, when the data says (used for aggregator sources)
  address?: string | null     // street address, when the data gives it apart from the venue name
}

const MAX_TRIBE_PAGES = 6       // 50 per page → up to 300 upcoming events
const DESCRIPTION_CHARS = 600

// ── Shared helpers ───────────────────────────────────────────────────────────

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&hellip;/gi, '…')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

/** HTML → plain text, paragraphs kept as line breaks, cut at a sentence near the limit. */
function plainText(html: unknown): string | null {
  if (typeof html !== 'string' || !html.trim()) return null
  const text = decode(html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
  if (!text) return null
  if (text.length <= DESCRIPTION_CHARS) return text
  const cut = text.slice(0, DESCRIPTION_CHARS)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'))
  return (end > 200 ? cut.slice(0, end + 1) : cut.trimEnd() + '…')
}

function clockPT(d: Date): string {
  return d.toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hour12: true })
}

function datePT(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
}

function clock(hh: number, mm: number): string {
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  return `${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`
}

/**
 * schema.org dates: "2026-12-20" (all day), "2026-12-20T19:30" (local),
 * "2026-12-20T19:30:00-08:00" / "...Z" (with a zone → converted to Pacific).
 */
export function readIsoDate(value: unknown): { date: string; time: string | null } | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  const m = v.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/)
  if (!m) return null
  const [, day, hh, mm, zone] = m
  if (!hh) return { date: day, time: 'All day' }
  if (zone) {
    const d = new Date(v.replace(' ', 'T'))
    if (isNaN(d.getTime())) return null
    return { date: datePT(d), time: clockPT(d) }
  }
  return { date: day, time: clock(Number(hh), Number(mm)) }
}

function costFromOffers(offers: unknown): string | null {
  const list = Array.isArray(offers) ? offers : offers ? [offers] : []
  for (const o of list as Record<string, unknown>[]) {
    const price = o?.price ?? o?.lowPrice
    if (price === 0 || price === '0' || price === '0.00') return 'Free'
    if (price != null && String(price).trim()) return `$${String(price).replace(/^\$/, '')}`
  }
  return null
}

function imageOf(image: unknown): string | null {
  if (typeof image === 'string') return image
  if (Array.isArray(image)) return imageOf(image[0])
  if (image && typeof image === 'object' && typeof (image as { url?: unknown }).url === 'string') return (image as { url: string }).url
  return null
}

// ── WordPress The Events Calendar ────────────────────────────────────────────

/** The REST address for a site, e.g. https://friendsofmttam.org/wp-json/tribe/events/v1/events */
export function tribeApiUrl(anyPageOnSite: string): string | null {
  try { return `${new URL(anyPageOnSite).origin}/wp-json/tribe/events/v1/events` } catch { return null }
}

export type TribeRead = { ok: true; events: StructuredEvent[]; total: number } | { ok: false; problem: string }

/** Upcoming events from a Tribe REST endpoint. ok with 0 events = a working, empty calendar. */
export async function readTribe(apiUrl: string, maxPages = MAX_TRIBE_PAGES): Promise<TribeRead> {
  const events: StructuredEvent[] = []
  let next: string | null = `${apiUrl}?per_page=50&start_date=${todayPT()}`
  let total = 0
  for (let page = 0; next && page < maxPages; page++) {
    const res = await fetchSource(next, 15000)
    if (!res.ok) return page === 0 ? { ok: false, problem: res.problem } : { ok: true, events, total }
    let data: { events?: unknown[]; total?: number; next_rest_url?: string }
    try { data = JSON.parse(res.text) } catch { return page === 0 ? { ok: false, problem: 'not a WordPress events calendar' } : { ok: true, events, total } }
    if (!Array.isArray(data.events)) return page === 0 ? { ok: false, problem: 'not a WordPress events calendar' } : { ok: true, events, total }
    total = Number(data.total) || 0
    for (const raw of data.events as Record<string, any>[]) {
      const ev = tribeEvent(raw)
      if (ev) events.push(ev)
    }
    next = typeof data.next_rest_url === 'string' ? data.next_rest_url : null
  }
  return { ok: true, events, total: Math.max(total, events.length) }
}

function tribeEvent(raw: Record<string, any>): StructuredEvent | null {
  const title = decode(String(raw.title || '')).replace(/<[^>]+>/g, '').trim()
  if (!title) return null
  let date: string | null = null
  let time: string | null = null
  if (raw.all_day) {
    date = String(raw.start_date || '').slice(0, 10)
    time = 'All day'
  } else if (typeof raw.utc_start_date === 'string') {
    const d = new Date(raw.utc_start_date.replace(' ', 'T') + 'Z')
    if (!isNaN(d.getTime())) { date = datePT(d); time = clockPT(d) }
  }
  if (!date && typeof raw.start_date === 'string') {
    const local = readIsoDate(raw.start_date)
    if (local) { date = local.date; time = local.time }
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const venue = raw.venue && !Array.isArray(raw.venue) ? raw.venue : null
  const cost = typeof raw.cost === 'string' && raw.cost.trim() ? decode(raw.cost.trim()) : null
  return {
    title,
    date,
    time,
    location: venue ? [decode(venue.venue || ''), venue.address].filter(Boolean).join(', ') || null : null,
    city: venue?.city || null,
    description: plainText(raw.description) || plainText(raw.excerpt),
    website: typeof raw.url === 'string' ? raw.url : null,
    image_url: raw.image && typeof raw.image === 'object' ? (raw.image.url || null) : null,
    cost: cost && /^(0|\$0(\.00)?|free)$/i.test(cost) ? 'Free' : cost,
    cancelled: /cancel/i.test(String(raw.status || '')),
    organizer: Array.isArray(raw.organizer) && raw.organizer[0]?.organizer ? decode(String(raw.organizer[0].organizer)) : null,
  }
}

// ── schema.org Event data on a page ──────────────────────────────────────────

export function readJsonLd(html: string, pageUrl: string): StructuredEvent[] {
  const today = todayPT()
  const out: StructuredEvent[] = []
  const seen = new Set<string>()
  for (const raw of jsonLdEvents(html)) {
    const title = decode(String(raw.name || '')).replace(/<[^>]+>/g, '').trim()
    const when = readIsoDate(raw.startDate)
    if (!title || !when || when.date < today) continue
    const key = `${title.toLowerCase()}|${when.date}|${when.time}`
    if (seen.has(key)) continue
    seen.add(key)
    const place = Array.isArray(raw.location) ? raw.location[0] : raw.location
    const address = place?.address
    const city = typeof address === 'object' ? address?.addressLocality || null : null
    const street = typeof address === 'string' ? address : address?.streetAddress
    const status = String(raw.eventStatus || '')
    let website: string | null = typeof raw.url === 'string' ? raw.url : null
    try { if (website) website = new URL(website, pageUrl).href } catch { website = null }
    out.push({
      title,
      date: when.date,
      time: when.time,
      location: [place?.name, street].filter(Boolean).map(String).join(', ') || null,
      city,
      description: plainText(raw.description),
      website,
      image_url: imageOf(raw.image),
      cost: costFromOffers(raw.offers),
      cancelled: /Cancelled|Postponed/i.test(status),
      organizer: typeof raw.organizer?.name === 'string' ? decode(raw.organizer.name) : null,
    })
  }
  return out
}

// ── Revize calendars ─────────────────────────────────────────────────────────
// Revize (many small-town government and library sites, e.g. sausalitolibrary.org)
// loads its calendar from …/_assets_/plugins/revizeCalendar/calendar_data_handler.php
// ?webspace=<site>&relative_revize_url=//builder1.revize.com&protocol=https:
// as a JSON list: title, start ("2026-10-06T11:00:00", local), end, allDay, location,
// desc (URL-encoded HTML), url, image, rrule ("DTSTART:…\nRRULE:…\nEXDATE:…").
// Repeating events are expanded into dates with ical.js.

const REVIZE_DAYS_AHEAD = 90

export function revizeDataUrl(siteUrl: string, webspace: string, builderHost = 'builder1.revize.com'): string | null {
  try {
    const origin = new URL(siteUrl).origin
    return `${origin}/_assets_/plugins/revizeCalendar/calendar_data_handler.php?webspace=${encodeURIComponent(webspace)}&relative_revize_url=//${builderHost}&protocol=https:`
  } catch { return null }
}

export type RevizeRead = { ok: true; events: StructuredEvent[]; entries: number } | { ok: false; problem: string }

export async function readRevize(dataUrl: string): Promise<RevizeRead> {
  const res = await fetchSource(dataUrl, 20000)
  if (!res.ok) return { ok: false, problem: res.problem }
  let list: unknown
  try { list = JSON.parse(res.text) } catch { return { ok: false, problem: 'not a Revize calendar' } }
  if (!Array.isArray(list)) return { ok: false, problem: 'not a Revize calendar' }

  const today = todayPT()
  const last = datePT(new Date(Date.now() + REVIZE_DAYS_AHEAD * 86400_000))
  const events: StructuredEvent[] = []
  for (const raw of list as Record<string, any>[]) {
    const title = decode(String(raw.title || '')).replace(/<[^>]+>/g, '').trim()
    if (!title || typeof raw.start !== 'string') continue
    const allDay = raw.allDay === true || raw.allDay === 'true'
    let description: string | null = null
    if (typeof raw.desc === 'string' && raw.desc) {
      let html = raw.desc
      try { html = decodeURIComponent(html.replace(/\+/g, ' ')) } catch { /* not encoded */ }
      description = plainText(html)
    }
    const base = {
      title,
      location: typeof raw.location === 'string' && raw.location.trim() ? decode(raw.location.trim()) : null,
      city: null,
      description,
      website: typeof raw.url === 'string' && /^https?:/.test(raw.url) ? raw.url : null,
      image_url: typeof raw.image === 'string' && /^https?:/.test(raw.image) ? raw.image : null,
      cost: null,
      cancelled: /\bcancel+ed\b/i.test(title),
    }
    for (const start of revizeOccurrences(raw, last)) {
      const date = start.slice(0, 10)
      if (date < today || date > last) continue
      const time = allDay || start.length < 16 ? 'All day' : clock(Number(start.slice(11, 13)), Number(start.slice(14, 16)))
      events.push({ ...base, date, time })
    }
  }
  return { ok: true, events, entries: list.length }
}

/** Start times ("YYYY-MM-DDTHH:MM:SS", local) of an entry: itself, or its repeat rule's dates up to `last`. */
function revizeOccurrences(raw: Record<string, any>, last: string): string[] {
  const start = String(raw.start).replace(' ', 'T')
  if (typeof raw.rrule !== 'string' || !raw.rrule.includes('RRULE')) return [start]
  const lines = raw.rrule.split(/\r?\n/)
  const value = (name: string) => lines.filter((l: string) => l.toUpperCase().startsWith(`${name}:`)).flatMap((l: string) => l.slice(name.length + 1).split(','))
  const toIso = (v: string) => v.replace(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?Z?$/, (_, y, mo, d, h = '00', mi = '00', s = '00') => `${y}-${mo}-${d}T${h}:${mi}:${s}`)
  const first = value('DTSTART')[0] ? toIso(value('DTSTART')[0]) : start
  const skip = new Set(value('EXDATE').map(toIso))
  const out = new Set<string>(value('RDATE').map(toIso))
  try {
    const rule = ICAL.Recur.fromString(value('RRULE')[0])
    const it = rule.iterator(ICAL.Time.fromDateTimeString(first))
    for (let i = 0, next = it.next(); next && i < 500; i++, next = it.next()) {
      const iso = next.toString().slice(0, 19)
      if (iso.slice(0, 10) > last) break
      out.add(iso.length === 10 ? `${iso}T00:00:00` : iso)
    }
  } catch (err) {
    console.warn('Revize repeat rule not understood:', raw.rrule, err)
    out.add(first)
  }
  return [...out].filter(s => !skip.has(s)).sort()
}

// ── BiblioCommons library calendars ──────────────────────────────────────────
// Many public libraries (Marin County Free Library: marinlibrary.bibliocommons.com)
// show events with JavaScript from BiblioCommons' public data address:
//   https://gateway.bibliocommons.com/v2/libraries/<library>/events?limit=100&page=N
// → { events: { items, pagination: { pages } }, entities: { events, locations, images, eventAudiences } }.
// Each event: definition.{ title, start "2027-01-28T17:30" (local), end, description (HTML),
// branchLocationId, isCancelled, featuredImageId, audienceIds }. The gateway ignores a
// branch filter, so a source's branches (?locations=MN,MF on its address) are picked here.
// Read without AI. Event page: https://<library>.bibliocommons.com/events/<id>.

const BIBLIO_DAYS_AHEAD = 90
const BIBLIO_MAX_PAGES = 15   // 100 per page

/** "https://marinlibrary.bibliocommons.com/v2/events?locations=MN" → library + branch codes. */
export function parseBiblioCommons(url: string): { library: string; branches: string[] } | null {
  try {
    const u = new URL(url)
    const lib = u.hostname.match(/^([a-z0-9-]+)\.bibliocommons\.com$/i)?.[1]
      || (u.hostname === 'gateway.bibliocommons.com' ? u.pathname.match(/\/libraries\/([^/]+)/)?.[1] : undefined)
    if (!lib || lib === 'gateway' || lib === 'www') return null
    const branches = (u.searchParams.get('locations') || '').split(',').map(b => b.trim().toUpperCase()).filter(Boolean)
    return { library: lib.toLowerCase(), branches }
  } catch { return null }
}

export type BiblioRead = { ok: true; events: StructuredEvent[]; entries: number } | { ok: false; problem: string }

export async function readBiblioCommons(sourceUrl: string): Promise<BiblioRead> {
  const parsed = parseBiblioCommons(sourceUrl)
  if (!parsed) return { ok: false, problem: 'not a BiblioCommons events address' }
  const { library, branches } = parsed
  const today = todayPT()
  const last = datePT(new Date(Date.now() + BIBLIO_DAYS_AHEAD * 86400_000))
  const events: StructuredEvent[] = []
  let entries = 0

  for (let page = 1; page <= BIBLIO_MAX_PAGES; page++) {
    const res = await fetchSource(`https://gateway.bibliocommons.com/v2/libraries/${encodeURIComponent(library)}/events?limit=100&page=${page}`, 20000)
    if (!res.ok) return page === 1 ? { ok: false, problem: res.problem } : { ok: true, events, entries }
    let data: any
    try { data = JSON.parse(res.text) } catch { return { ok: false, problem: 'not BiblioCommons event data' } }
    const ids: string[] = data?.events?.items
    const ent = data?.entities || {}
    if (!Array.isArray(ids)) return { ok: false, problem: 'not BiblioCommons event data' }

    for (const id of ids) {
      entries++
      const raw = ent.events?.[id]
      const d = raw?.definition
      if (!d || typeof d.title !== 'string' || typeof d.start !== 'string') continue
      const branch: string | null = d.branchLocationId || null
      if (branches.length && (!branch || !branches.includes(String(branch).toUpperCase()))) continue
      const date = d.start.slice(0, 10)
      if (date < today || date > last) continue

      const loc = branch ? ent.locations?.[branch] : null
      const name = typeof loc?.name === 'string' ? loc.name.trim() : ''
      const a = loc?.address || {}
      const street = [a.number, a.street].filter(Boolean).join(' ')
      const address = [street, a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null
      const audiences = (Array.isArray(d.audienceIds) ? d.audienceIds : [])
        .map((aid: string) => ent.eventAudiences?.[aid]?.name).filter(Boolean)
      const description = plainText(d.description)
      const image = d.featuredImageId ? ent.images?.[d.featuredImageId]?.url : null
      const hh = Number(d.start.slice(11, 13)), mm = Number(d.start.slice(14, 16))

      events.push({
        title: decode(d.title).replace(/<[^>]+>/g, '').trim(),
        date,
        time: d.start.length >= 16 && !isNaN(hh) ? clock(hh, mm) : 'All day',
        location: name ? (/library/i.test(name) ? name : `${name} Library`) : null,
        address,
        city: typeof a.city === 'string' ? a.city : null,
        // Who it's for helps visitors and the kids & teens switch.
        description: [description, audiences.length ? `For: ${audiences.join(', ')}` : ''].filter(Boolean).join('\n') || null,
        website: `https://${library}.bibliocommons.com/events/${id}`,
        image_url: typeof image === 'string' && /^https?:/.test(image) ? image : null,
        cost: null,
        cancelled: d.isCancelled === true,
      })
    }
    const pages = Number(data?.events?.pagination?.pages) || 1
    if (page >= pages) break
  }
  return { ok: true, events, entries }
}

