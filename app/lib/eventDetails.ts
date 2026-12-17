import Anthropic from '@anthropic-ai/sdk'
import { logAiUsage } from './aiUsage'
import { fetchSource } from './fetchSource'

// Fills in an imported event's description (and cost) from the event's own web
// page, for feeds that send little or nothing: CivicPlus city calendars send only
// a link, some feeds send just a title. Server-only.
//
// Order, most reliable first:
//   1. schema.org Event data in the page (JSON-LD) — the site's own structured data
//   2. AI reading the page text (small model) — works on any layout
// Nothing is invented: if the page doesn't describe this event, the result is null.

export type EventDetails = { description: string | null; cost: string | null; via: 'json-ld' | 'ai' }

const MIN_USEFUL = 40          // shorter than this isn't a description worth saving
const MAX_DESCRIPTION = 1200   // keep descriptions calendar-sized
const DETAILS_MODEL = 'claude-haiku-4-5-20251001'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 })

/** True when a saved description is missing or too thin to be useful. */
export function needsDescription(description: string | null | undefined, title: string): boolean {
  const d = (description || '').trim()
  if (d.length < 30) return true
  return d.toLowerCase() === title.trim().toLowerCase()
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;|&mdash;/g, '-')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

function clean(text: string): string {
  return decodeEntities(text.replace(/<[^>]+>/g, ' '))
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function trimToLength(text: string): string {
  if (text.length <= MAX_DESCRIPTION) return text
  const cut = text.slice(0, MAX_DESCRIPTION)
  const lastStop = cut.lastIndexOf('. ')
  // End on a full sentence when one ends reasonably late; otherwise mark the cut.
  if (lastStop > MAX_DESCRIPTION * 0.6) return cut.slice(0, lastStop + 1).trim()
  return cut.trim() + '…'
}

/** Readable text of a page: scripts, styles and menus removed.
 *  Never strip <form>, <header> or <footer> wholesale: ASP.NET sites (CivicPlus
 *  city calendars) wrap the entire page in one <form>, and some themes put the
 *  main content inside <header>/<footer> wrappers. */
export function pageText(html: string): string {
  const body = html
    .replace(/<(script|style|noscript|svg|nav|select|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|dd|dt)>/gi, '\n')
  return clean(body)
}

/** Start a little before the first mention of the title, so long menus at the
 *  top of the page don't use up the text sent to the AI. */
export function focusOn(text: string, title: string): string {
  const at = text.toLowerCase().indexOf(title.toLowerCase().slice(0, 40))
  const start = at > 2000 ? at - 500 : 0
  return text.slice(start, start + 12000)
}

/** schema.org Event objects from JSON-LD blocks (handles arrays and @graph). */
export function jsonLdEvents(html: string): any[] {
  const out: any[] = []
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || []
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(visit); return }
    const type = node['@type']
    const types = Array.isArray(type) ? type : [type]
    if (types.some((t: any) => typeof t === 'string' && /Event$/.test(t))) out.push(node)
    if (node['@graph']) visit(node['@graph'])
  }
  for (const block of blocks) {
    const json = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '')
    try { visit(JSON.parse(json)) } catch { /* malformed JSON-LD — ignore */ }
  }
  return out
}

function costFromOffers(offers: any): string | null {
  const list = Array.isArray(offers) ? offers : offers ? [offers] : []
  for (const o of list) {
    if (o?.price === 0 || o?.price === '0' || o?.price === '0.00') return 'Free'
    if (o?.price) return `$${String(o.price).replace(/^\$/, '')}`
  }
  return null
}

function fromJsonLd(html: string, title: string): EventDetails | null {
  const events = jsonLdEvents(html)
  if (events.length === 0) return null
  // A page listing several events: use the one whose name matches.
  const t = title.toLowerCase()
  const ev = events.length === 1
    ? events[0]
    : events.find(e => typeof e.name === 'string' && (e.name.toLowerCase().includes(t) || t.includes(e.name.toLowerCase())))
  if (!ev || typeof ev.description !== 'string') return null
  const description = trimToLength(clean(ev.description))
  if (description.length < MIN_USEFUL) return null
  return { description, cost: costFromOffers(ev.offers), via: 'json-ld' }
}

// null = the page doesn't describe the event; undefined = the AI call failed.
async function fromAi(text: string, title: string, date: string): Promise<EventDetails | null | undefined> {
  if (text.length < 80) return null
  const prompt = `Below is the text of a web page. Find the description of this event:
Event: ${title}
Date: ${date}

Rules:
- Use only facts stated on the page. Never invent or guess.
- description: what the event is, in the page's own words, 1–4 sentences, plain text. Include who performs or leads it and anything attendees should know (e.g. dress, bring, waiver). Leave out the date, time and address (shown elsewhere).
- cost: the price exactly as stated (e.g. "$20 at the door, cash only"), "Free" if the page says free, otherwise null.
- If the page doesn't describe this event (e.g. it's a list of many events, an error page, or about something else), return nulls.

Reply with JSON only: {"description": string or null, "cost": string or null}

PAGE TEXT:
${text}`
  try {
    const res = await anthropic.messages.create({
      model: DETAILS_MODEL,
      max_tokens: 500,
      messages: [{ role: 'user', content: prompt }],
    })
    await logAiUsage({ purpose: 'describe', model: DETAILS_MODEL, usage: res.usage })
    const reply = res.content[0]?.type === 'text' ? res.content[0].text : ''
    const json = reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)
    const parsed = JSON.parse(json)
    const description = typeof parsed.description === 'string' ? trimToLength(clean(parsed.description)) : ''
    const cost = typeof parsed.cost === 'string' && parsed.cost.trim() ? parsed.cost.trim().slice(0, 120) : null
    if (description.length < MIN_USEFUL) return cost ? { description: null, cost, via: 'ai' } : null
    return { description, cost, via: 'ai' }
  } catch (err) {
    console.error('Event details AI failed for:', title, err)
    return undefined
  }
}

export type DetailsResult = { found: EventDetails | null; problem: string | null }

/** Reads the event's page. `problem` says why nothing was found (shown in Admin). */
export async function fetchEventDetails(ev: { url: string; title: string; date: string }): Promise<DetailsResult> {
  if (!/^https?:\/\//i.test(ev.url)) return { found: null, problem: 'no event page link' }
  const page = await fetchSource(ev.url, 10000)
  if (!page.ok) return { found: null, problem: `couldn't open the event page: ${page.problem}` }
  if (page.text.includes('BEGIN:VCALENDAR')) return { found: null, problem: 'the link is the feed itself, not an event page' }
  const ld = fromJsonLd(page.text, ev.title)
  if (ld) return { found: ld, problem: null }
  const text = focusOn(pageText(page.text), ev.title)
  if (text.length < 80) return { found: null, problem: `the event page had almost no readable text (${text.length} characters)` }
  const ai = await fromAi(text, ev.title, ev.date)
  if (ai?.description) return { found: ai, problem: null }
  return { found: ai ?? null, problem: ai === undefined ? 'AI request failed' : 'the event page has no description of this event' }
}
