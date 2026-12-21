import Anthropic from '@anthropic-ai/sdk'
import { readPage } from './pageReader'
import { BLOCK_PAGE } from './detectSource'
import { pageText } from './eventDetails'
import { logAiUsage } from './aiUsage'

// Reading a place's happy hour from its own website (Dec 17, 2026).
// 1. Read the home page and up to 4 links on it whose text or address says
//    "happy hour" (else "specials", "bar"/"drinks", "menu") — readPage, a real
//    browser for pages that load with JavaScript.
// 2. Keep only the lines that look like a happy hour or weekly special
//    (specialsText, below). No AI when there are none.
// 3. A small AI model turns those lines into days, times and deal.
//    About 0.2¢ per place. Nothing is saved here: the admin page shows the result first.

const HH_MODEL = 'claude-haiku-4-5-20251001'
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 })
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const TAGS = ['beer', 'wine', 'cocktails', 'food'] as const

export type HappyHourItem = { days: string[]; start_time: string; end_time: string | null; deal: string; tags: string[] }
export type HappyHourRead = { readUrl: string | null; items: HappyHourItem[]; note: string }

const LINK_WORDS: [RegExp, number][] = [[/happy[\s-]*hour/i, 3], [/special/i, 2], [/\bbar\b|drinks|cocktail/i, 1], [/menu|\bfood\b/i, 1], [/\.pdf(\?|$)/i, 1]]

function candidateLinks(html: string, base: string): { url: string; score: number }[] {
  const out = new Map<string, number>()
  let host = ''
  try { host = new URL(base).host.replace(/^www\./, '') } catch { return [] }
  // href="…", href='…' or href=… (no quotes).
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1] ?? m[2] ?? m[3] ?? '').split('#')[0]; const text = m[4].replace(/<[^>]+>/g, ' ')
    if (!href || /\.(png|jpe?g|gif|webp|svg|zip|docx?)(\?|$)/i.test(href) || /^(mailto|tel|javascript):/i.test(href)) continue
    let url: URL
    try { url = new URL(href, base) } catch { continue }
    if (url.host.replace(/^www\./, '') !== host && !/\.pdf(\?|$)/i.test(url.pathname)) continue
    if (url.pathname === '/' || url.pathname === '') continue
    const hay = `${text} ${url.pathname}`
    const score = LINK_WORDS.reduce((s, [re, w]) => s + (re.test(hay) ? w : 0), 0)
    if (score > 0) out.set(url.href, Math.max(out.get(url.href) || 0, score))
  }
  return [...out].map(([url, score]) => ({ url, score })).sort((a, b) => b.score - a.score)
}

// Websites Google sometimes lists that aren't the place's own site.
const PLATFORM = /(^|\.)(toasttab|resy|opentable|yelp|facebook|instagram|linktr|doordash|ubereats|grubhub|squareup|square\.site|clover|tripadvisor|google)\.(com|ee|site)$/i

// Common addresses for menus and specials, tried when the home page has no such links
// (menus built with JavaScript, or links the reader can't see).
const COMMON_PATHS = ['/happy-hour', '/specials', '/menu', '/menus', '/food-menu', '/drink-menu', '/drinks']

// What a happy hour looks like (Dec 21, 2026). Places name theirs anything —
// "Oyster Hour", "Social Hour", "Taco Tuesday" — so besides the common names, a line
// counts when it has a day (or "daily"), a time and either "<word> hour" or deal
// words ($1, half-price, % off…). Opening hours have no deal words, so they don't count.
const NAMED = /happy[\s-]*hours?|aperitivo|apr[eè]s|early bird|bar specials?|taco tuesday|wine wednesday|industry night/i
const DAY = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b|\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b|\bdaily\b|every\s*day|\bweekdays?\b|\bweeknights?\b|\bnightly\b/i
const TIME = /\b\d{1,2}(:\d{2})?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])|\b\d{1,2}(:\d{2})?\s*(-|–|—|to|until)\s*\d{1,2}(:\d{2})?\b|\buntil close\b/i
const DEAL = /\$\s?\d|half[\s-]*(price|off)|\d+\s*%\s*off|\$?\d+\s*off\b|\bdollar\b|\bdeals?\b|\bdiscount|\bbogo\b|two[\s-]for[\s-]one|2[\s-]for[\s-]1|\bspecials?\b/i
const NOT_A_DEAL_HOUR = new Set(['opening', 'business', 'office', 'kitchen', 'store', 'an', 'one', 'per', 'half', 'the', 'every', 'each', 'last', 'first', 'rush', 'lunch', 'dinner', 'brunch', 'service'])

function namedHour(line: string): boolean {
  for (const m of line.matchAll(/\b([a-z]+)\s+hour\b/gi)) if (!NOT_A_DEAL_HOUR.has(m[1].toLowerCase())) return true
  return false
}

/** True when a line reads like a happy hour or weekly special. Exported for tests. */
export function looksLikeSpecial(line: string): boolean {
  if (NAMED.test(line)) return true
  if (line.length > 600) return false
  return DAY.test(line) && TIME.test(line) && (namedHour(line) || DEAL.test(line))
}

/** The parts of a page that read like happy hours or weekly specials, with a little
 *  text around each (the deal is often on the next line); null when there are none. */
export function specialsText(text: string): string | null {
  // Some sites run a whole menu together on one line: split long lines into sentences.
  const lines = text.split(/\n+/)
    .flatMap(l => l.length > 400 ? l.split(/(?<=[.!?])\s+(?=[A-Z0-9$*])|\s+[·•|]\s+/) : [l])
    .map(l => l.trim()).filter(Boolean)
  const keep = new Set<number>()
  // Sites often put the day, the deal and the time in separate boxes (a "WEDNESDAY"
  // heading, the deal, "04:00 PM - 09:00 PM" in its own column), so a line also counts
  // when it and the next two lines read like a special together.
  lines.forEach((line, i) => {
    const together = lines.slice(i, i + 3).filter(l => l.length <= 400).join(' ')
    if (!looksLikeSpecial(line) && !looksLikeSpecial(together)) return
    for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 6); j++) keep.add(j)
  })
  if (!keep.size) return null
  const out: string[] = []
  let last = -2
  for (const i of [...keep].sort((a, b) => a - b)) { if (i > last + 1 && out.length) out.push('…'); out.push(lines[i]); last = i }
  return out.join('\n').slice(0, 6000)
}

export { candidateLinks }

/** A page's text: PDFs (menus, happy hour flyers) are read as documents. */
async function readText(url: string, opts: { preferBrowser?: boolean } = {}): Promise<{ ok: true; text: string; html: string; via: string } | { ok: false; problem: string }> {
  if (/\.pdf(\?|$)/i.test(url)) return readPdf(url)
  const page = await readPage(url, { datesExpected: false, ...opts })
  if (!page.ok) return page
  // A link without ".pdf" can still send a PDF; readPage then holds its raw bytes.
  if (page.html.startsWith('%PDF')) return readPdf(url)
  return { ok: true, text: pageText(page.html), html: page.html, via: page.via === 'browserless' ? 'browser' : 'direct' }
}

async function readPdf(url: string): Promise<{ ok: true; text: string; html: string; via: string } | { ok: false; problem: string }> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) })
    if (!res.ok) return { ok: false, problem: `the PDF answered ${res.status}` }
    const { extractText, getDocumentProxy } = await import('unpdf')
    const pdf = await getDocumentProxy(new Uint8Array(await res.arrayBuffer()))
    const { text } = await extractText(pdf, { mergePages: true })
    const t = String(text || '').trim()
    // A PDF that is only a picture has no text to read.
    if (t.length < 20) return { ok: false, problem: 'the PDF is a picture with no text' }
    return { ok: true, text: t, html: '', via: 'pdf' }
  } catch {
    return { ok: false, problem: 'the PDF couldn’t be read' }
  }
}

export async function readHappyHour(place: { name: string; website: string }): Promise<HappyHourRead> {
  let host = ''
  try { host = new URL(place.website).host.replace(/^www\./, '') } catch { return { readUrl: null, items: [], note: `The website address looks wrong (${place.website}). Fix it with Add by hand.` } }
  if (PLATFORM.test(host)) return { readUrl: null, items: [], note: `Google lists ${host} as the website, not the place's own site. Add its happy hour by hand.` }

  let first = await readText(place.website)
  if (!first.ok) return { readUrl: null, items: [], note: `Couldn’t open ${place.website} (${first.problem}).` }
  let links = candidateLinks(first.html, place.website).slice(0, 4).map(l => l.url)
  // No menu links in the download: many restaurant sites build their menus with
  // JavaScript, so look at the page in a real browser once.
  if (!links.length && first.via === 'direct') {
    const rendered = await readText(place.website, { preferBrowser: true })
    if (rendered.ok) { first = rendered; links = candidateLinks(first.html, place.website).slice(0, 4).map(l => l.url) }
  }
  const title = (first.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim()
  if (BLOCK_PAGE.test(title) || BLOCK_PAGE.test(first.text.slice(0, 600))) {
    return { readUrl: null, items: [], note: `${host} blocks automated readers (it showed “${(title || first.text).slice(0, 60)}”). Add its happy hour by hand.` }
  }

  // The home page and its best "happy hour" / specials / bar / menu / PDF links (up to
  // 4); common menu addresses when it has none. Reading pages costs nothing; everything
  // that looks like a special goes to the AI in one call.
  const pages: { url: string; text: string }[] = []
  const log = [`${host} (${first.via}, ${links.length} menu link${links.length === 1 ? '' : 's'})`]
  const homeText = specialsText(first.text)
  if (homeText) pages.push({ url: place.website, text: homeText })
  const guessed = !links.length
  if (guessed) {
    // Only addresses that exist (a quick check, so missing pages don't open the browser).
    const checks = await Promise.all(COMMON_PATHS.map(async p => {
      const url = new URL(p, place.website).href
      try { const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) }); return r.ok ? url : null } catch { return null }
    }))
    links = checks.filter((u): u is string => !!u)
  }
  for (const url of links) {
    const page = await readText(url)
    const short = url.replace(/^https?:\/\/(www\.)?/, '')
    if (!page.ok) { log.push(`${short} (${page.problem})`); continue }
    log.push(`${short}${page.via === 'pdf' ? ' (PDF)' : ''}`)
    const t = specialsText(page.text)
    if (t && !pages.some(p => p.text === t)) pages.push({ url, text: t })
    if (guessed && pages.length) break
  }
  if (!pages.length) return { readUrl: null, items: [], note: `No happy hour or weekly special found. Read: ${log.join('; ')}.` }
  const found = { url: pages[0].url, text: pages.map(p => `[Page: ${p.url}]\n${p.text}`).join('\n\n').slice(0, 9000) }

  const prompt = `Below is text from the website of ${place.name}, a bar or restaurant. List its regular happy hours and other standing weekly specials. They often have their own names — "Oyster Hour", "Social Hour", "Taco Tuesday", "Wine Wednesday" — and all of those count.

Rules:
- Only what the text states. Never guess days or times.
- One entry per distinct time window. days: from ${DAYS.join(', ')}. start_time / end_time like "3:00 PM"; end_time "Close" if it runs to close; null if not stated.
- deal: a short plain summary of the specials (under 120 characters), keeping its name and any limits, e.g. "One Dollar Oyster Hour: $1 oysters (limit 24), not on holidays".
- tags: any of ${TAGS.join(', ')} that apply.
- Ignore opening hours, one-time events, private parties and holiday hours.
- If the text has no regular happy hour or weekly special with days and a start time, answer [].

Reply with a JSON array only:
[{"days":["Mon","Tue"],"start_time":"3:00 PM","end_time":"6:00 PM","deal":"...","tags":["beer","food"]}]

TEXT:
${found.text}`
  try {
    const res = await anthropic.messages.create({ model: HH_MODEL, max_tokens: 600, messages: [{ role: 'user', content: prompt }] })
    await logAiUsage({ purpose: 'happyhour', model: HH_MODEL, usage: res.usage })
    const reply = res.content[0]?.type === 'text' ? res.content[0].text : '[]'
    const parsed = JSON.parse(reply.slice(reply.indexOf('['), reply.lastIndexOf(']') + 1) || '[]')
    const items = (Array.isArray(parsed) ? parsed : []).map(cleanItem).filter((i): i is HappyHourItem => !!i)
    return { readUrl: found.url, items, note: items.length ? `Found on ${pages.map(p => p.url).join(', ')}` : `The website mentions specials but gives no regular days and times (${found.url}).` }
  } catch (err) {
    return { readUrl: found.url, items: [], note: `Reading failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}

export function cleanItem(raw: any): HappyHourItem | null {
  if (!raw || typeof raw !== 'object') return null
  const days = (Array.isArray(raw.days) ? raw.days : []).map((d: unknown) => DAYS.find(x => x.toLowerCase() === String(d).slice(0, 3).toLowerCase())).filter(Boolean) as string[]
  const start = clock(raw.start_time)
  const deal = String(raw.deal || '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!days.length || !start || !deal) return null
  const endRaw = String(raw.end_time || '').trim()
  const end = /^close/i.test(endRaw) ? 'Close' : clock(endRaw)
  const tags = (Array.isArray(raw.tags) ? raw.tags : []).map((t: unknown) => String(t).toLowerCase()).filter((t: string) => (TAGS as readonly string[]).includes(t))
  return { days: DAYS.filter(d => days.includes(d)), start_time: start, end_time: end, deal, tags: [...new Set(tags)] as string[] }
}

/** "3pm" / "15:00" / "3:00 PM" → "3:00 PM"; else null. */
export function clock(value: unknown): string | null {
  const m = String(value || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i)
  if (!m) return null
  let h = Number(m[1]); const min = Number(m[2] || 0)
  const ap = (m[3] || '').toLowerCase().replace(/\./g, '')
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null
  if (!ap && !m[2]) return null
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  return `${h % 12 === 0 ? 12 : h % 12}:${String(min).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
