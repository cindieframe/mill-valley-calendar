// Finds each Sweetwater event's own page, so imported events link there instead
// of the homepage. The Sweetwater email has no usable links, but the venue's
// list view (/events/?view=list) shows every upcoming show, each with its page link
// and date, on one page. One plain fetch per import — no AI.

import { titleSimilarity } from './titleMatch'

export const SWEETWATER_LIST_URL = 'https://sweetwatermusichall.org/events/'
const LIST_VIEW = 'https://sweetwatermusichall.org/events/?view=list'
const SITE = 'https://sweetwatermusichall.org'

export type SweetwaterLink = { url: string; date: string; title: string }

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}
// "Sun, Jan 17, 2027" or "Sunday, January 17, 2027"
const DATE_RE = /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i

function toText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|&#8217;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#8211;|&ndash;/g, '–').replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function readDate(text: string): string | null {
  const m = text.match(DATE_RE)
  if (!m) return null
  return `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`
}

/** Event links + dates from the list page's HTML. Exported for tests. */
export function parseSweetwaterList(html: string): SweetwaterLink[] {
  const byUrl = new Map<string, SweetwaterLink>()
  const anchor = /<a\b([^>]*?)href=["']((?:https?:\/\/(?:www\.)?sweetwatermusichall\.org)?\/event\/[^"'#?]+)["']([^>]*)>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = anchor.exec(html))) {
    const url = (m[2].startsWith('/') ? SITE + m[2] : m[2].replace('://www.', '://'))
    const attrs = `${m[1]} ${m[3]}`
    const inner = toText(m[4])
    // The date sits inside the link on this site; if not, look just after it.
    const date = readDate(inner) || readDate(toText(html.slice(anchor.lastIndex, anchor.lastIndex + 1500)))
    const titleAttr = attrs.match(/title=["']([^"']+)["']/i)?.[1]
    const slug = url.replace(/^.*\/event\//, '').split('/')[0].replace(/-\d+$/, '').replace(/-/g, ' ')
    const title = toText(titleAttr || '') || inner.replace(DATE_RE, '').trim() || slug
    const prev = byUrl.get(url)
    if (!prev) byUrl.set(url, { url, date: date || '', title })
    else {
      if (!prev.date && date) prev.date = date
      if (prev.title === slug && title !== slug) prev.title = title
    }
  }
  return [...byUrl.values()].filter(l => l.date)
}

/** Downloads the list page. Empty list if the site can't be reached. */
export async function loadSweetwaterLinks(): Promise<SweetwaterLink[]> {
  try {
    const res = await fetch(LIST_VIEW, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Townstir/1.0; +https://townstir.com)' },
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    })
    if (!res.ok) return []
    return parseSweetwaterList(await res.text())
  } catch {
    return []
  }
}

/** The page for one show: same date, most similar title. Sold-out variants are told apart by the slug. */
export function findSweetwaterLink(links: SweetwaterLink[], ev: { title: string; date: string; soldOut?: boolean }): string | null {
  const sameDay = links.filter(l => l.date === ev.date)
  let best: SweetwaterLink | null = null
  let bestScore = 0
  for (const l of sameDay) {
    let score = titleSimilarity(ev.title, l.title)
    if (score < 0.5) continue
    const slugSoldOut = /sold-out/i.test(l.url)
    if (ev.soldOut !== undefined && slugSoldOut === ev.soldOut) score += 0.01
    if (score > bestScore) { best = l; bestScore = score }
  }
  return best?.url ?? null
}
