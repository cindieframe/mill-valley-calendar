import Anthropic from '@anthropic-ai/sdk'
import { readPage } from './pageReader'
import { pageText } from './eventDetails'
import { logAiUsage } from './aiUsage'

// Reading a place's happy hour from its own website (Dec 17, 2026).
// 1. Find the page: the address given, or a link on it whose text or address says
//    "happy hour" (else "specials", "bar", "menu").
// 2. Read it (a real browser for pages that load with JavaScript — readPage).
// 3. A small AI model turns the text around "happy hour" into days, times and deal.
//    About 0.2¢ per place. Nothing is saved here: the admin page shows the result first.

const HH_MODEL = 'claude-haiku-4-5-20251001'
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 })
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const TAGS = ['beer', 'wine', 'cocktails', 'food'] as const

export type HappyHourItem = { days: string[]; start_time: string; end_time: string | null; deal: string; tags: string[] }
export type HappyHourRead = { readUrl: string | null; items: HappyHourItem[]; note: string }

const LINK_WORDS: [RegExp, number][] = [[/happy[\s-]*hour/i, 3], [/special/i, 2], [/\bbar\b|drinks|cocktail/i, 1], [/menu/i, 1]]

function candidateLinks(html: string, base: string): { url: string; score: number }[] {
  const out = new Map<string, number>()
  let host = ''
  try { host = new URL(base).host.replace(/^www\./, '') } catch { return [] }
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]; const text = m[2].replace(/<[^>]+>/g, ' ')
    if (/\.(png|jpe?g|gif|webp|svg|zip|docx?)(\?|$)/i.test(href) || /^(mailto|tel):/i.test(href)) continue
    let url: URL
    try { url = new URL(href, base) } catch { continue }
    if (url.host.replace(/^www\./, '') !== host && !/\.pdf(\?|$)/i.test(url.pathname)) continue
    const hay = `${text} ${url.pathname}`
    const score = LINK_WORDS.reduce((s, [re, w]) => s + (re.test(hay) ? w : 0), 0)
    if (score > 0) out.set(url.href, Math.max(out.get(url.href) || 0, score))
  }
  return [...out].map(([url, score]) => ({ url, score })).sort((a, b) => b.score - a.score)
}

/** Text near the words "happy hour" (or the whole page when it never says so). */
function aroundHappyHour(text: string): string | null {
  const re = /happy[\s-]*hours?|aperitivo|apr[eè]s|early bird|bar specials?|taco tuesday|wine wednesday|industry night/gi
  const hits = [...text.matchAll(re)].map(m => m.index || 0)
  if (!hits.length) return null
  const parts: string[] = []
  let lastEnd = -1
  for (const at of hits) {
    const start = Math.max(0, at - 600), end = Math.min(text.length, at + 1600)
    if (start <= lastEnd) { parts[parts.length - 1] += text.slice(lastEnd, end); lastEnd = end; continue }
    parts.push(text.slice(start, end)); lastEnd = end
  }
  return parts.join('\n…\n').slice(0, 9000)
}

export async function readHappyHour(place: { name: string; website: string }): Promise<HappyHourRead> {
  const first = await readPage(place.website)
  if (!first.ok) return { readUrl: null, items: [], note: `Couldn’t open the website (${first.problem}).` }

  // The home page first, then its best "happy hour"/specials/menu links, until one mentions it.
  const tried: string[] = []
  let found: { url: string; text: string } | null = null
  const homeText = pageText(first.html)
  const near = aroundHappyHour(homeText)
  tried.push(place.website)
  if (near) found = { url: place.website, text: near }
  if (!found) {
    for (const link of candidateLinks(first.html, place.website).slice(0, 4)) {
      const page = await readPage(link.url)
      tried.push(link.url)
      if (!page.ok) continue
      const t = aroundHappyHour(pageText(page.html))
      if (t) { found = { url: link.url, text: t }; break }
    }
  }
  if (!found) return { readUrl: null, items: [], note: `No happy hour mentioned on the website (checked ${tried.length} page${tried.length > 1 ? 's' : ''}).` }

  const prompt = `Below is text from the website of ${place.name}, a bar or restaurant. List its regular happy hours and other standing weekly specials (e.g. "Taco Tuesday").

Rules:
- Only what the text states. Never guess days or times.
- One entry per distinct time window. days: from ${DAYS.join(', ')}. start_time / end_time like "3:00 PM"; end_time "Close" if it runs to close; null if not stated.
- deal: a short plain summary of the specials (under 120 characters), e.g. "$2 off draft beer and wine by the glass, half-price oysters".
- tags: any of ${TAGS.join(', ')} that apply.
- Ignore one-time events, private parties and holiday hours.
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
    return { readUrl: found.url, items, note: items.length ? `Found on ${found.url}` : `The website mentions a happy hour but gives no days and times (${found.url}).` }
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
