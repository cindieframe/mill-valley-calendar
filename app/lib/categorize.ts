import Anthropic from '@anthropic-ai/sdk'
import { logAiUsage } from './aiUsage'
import { kindPromptGuide, cleanKind, type EventKind } from './moderation'

// The ONE list of categories and tags every importer uses.
// Keys match the Post Event form and the calendar filters. When you add or
// change a category or tag, change it here and every importer follows.
export const CATEGORY_GUIDE: { key: string; means: string }[] = [
  { key: 'outdoors',  means: 'hikes, sports, yoga, fitness, nature walks, running, martial arts, dance' },
  { key: 'arts',      means: 'concerts, live music, theater, film, art shows, open studios, performances' },
  { key: 'food',      means: 'farmers markets, food and drink events, wine tastings, mixers, potlucks, trivia nights' },
  { key: 'community', means: 'volunteering, cleanups, neighborhood and nonprofit events, town celebrations' },
  { key: 'family',    means: 'kids, children, youth, teens, storytime, school and family activities' },
  { key: 'classes',   means: 'workshops, lectures, lessons, classes, demos, talks, learning' },
  { key: 'gov',       means: 'city council, planning, commissions, town halls, public hearings' },
]

export const TAG_GUIDE: { key: string; means: string }[] = [
  { key: 'free',      means: 'free to attend' },
  { key: 'family',    means: 'made specifically for children or families with children (storytime, kids classes and camps, family days, teen programs). NOT adult events that children may also attend, and NOT general community events, concerts, markets or festivals unless they are billed as for kids or families' },
  { key: 'wellness',  means: 'health or wellness focused' },
  { key: 'reg',       means: 'you must sign up, RSVP or register in advance (classes, workshops, limited-space programs). NOT just buying a ticket to a show or concert' },
  { key: 'volunteer', means: 'a volunteering opportunity' },
  { key: 'music',     means: 'LIVE MUSIC performance for an audience: musicians, a band, singer, DJ set, jazz/folk/rock night, concert, or open mic with music. NOT music lessons or classes, kids sing-alongs or music-and-movement sessions, lectures about music, film screenings, or musicals and musical theater (those are theater: arts category, no music tag)' },
]

const CATEGORY_KEYS = new Set(CATEGORY_GUIDE.map(c => c.key))
const TAG_KEYS = new Set(TAG_GUIDE.map(t => t.key))
const ALIASES: Record<string, string> = { youth: 'family', kids: 'family', 'live music': 'music', 'live-music': 'music' }

// Text block for any AI prompt that assigns categories/tags.
export function categoryPromptGuide(): string {
  return `Categories (pick all that apply, comma-separated keys):
${CATEGORY_GUIDE.map(c => `- ${c.key} (${c.means})`).join('\n')}

Tags (pick all that apply, comma-separated keys, or none):
${TAG_GUIDE.map(t => `- ${t.key} (${t.means})`).join('\n')}

Any event with the "music" tag also gets the "arts" category.
Use only the keys listed above.`
}

function cleanList(raw: unknown, valid: Set<string>): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []
  const out: string[] = []
  for (const p of parts) {
    const k = String(p).trim().toLowerCase()
    const key = ALIASES[k] ?? k
    if (valid.has(key) && !out.includes(key)) out.push(key)
  }
  return out
}

// Keeps only real keys, so invented ones (e.g. "senior") are dropped.
export function cleanCategories(raw: unknown): string {
  const cats = cleanList(raw, CATEGORY_KEYS)
  return (cats.length ? cats : ['community']).join(',')
}

export function cleanTags(raw: unknown): string {
  return cleanList(raw, TAG_KEYS).join(',')
}

// Free, deterministic rule: events that say they are live music are live
// music, whatever the AI answered (or if the AI call failed).
const LIVE_MUSIC_WORDS = /\blive music\b|\bconcerts?\b|\blive band\b|\bband\b.*\b(plays?|performs?|performance|live)\b|\bopen mic\b|\bmusic performance\b/i
const NOT_LIVE_MUSIC = /\b(lessons?|class(es)?|workshop|lecture|sing[- ]?along|storytime|music (and|&) movement|musical theat(er|re)|the musical|a musical)\b/i

export function looksLikeLiveMusic(text: string): boolean {
  return LIVE_MUSIC_WORDS.test(text) && !NOT_LIVE_MUSIC.test(text)
}

// Free, deterministic rule for the "family" tag (made for kids, teens or families
// with children), which the calendar's "Hide kids & teens" switch uses. Clear
// wording adds it whatever the AI answered; "adults only" / "21+" removes it.
// Generic words (kids, children, teens) count only in the title, because
// descriptions of adult events often say "kids free" or "fun for kids and adults".
const KIDS_ANYWHERE = new RegExp([
  String.raw`\bstory ?times?\b`, String.raw`\btoddlers?\b`, String.raw`\bpre-?school(ers)?\b`, String.raw`\blapsit\b`,
  String.raw`\bbaby (rhyme|lap|sign|story|music|time)`, String.raw`\btweens?\b`, String.raw`\blego\b`, String.raw`\bhomework help\b`,
  String.raw`\bteen (advisory|book|night|program|lounge|volunteer|writ|art|gaming|game|club|cafe|crafts?)`,
  String.raw`\bfor (kids|children|teens|tweens|families with)\b`,
  String.raw`\bkids['’]? (camp|class|club|craft|yoga|art|cooking|music|dance|theat|story|program)`,
  String.raw`\bchildren['’]?s (story|program|theat|class|choir|concert|museum|hour|book)`,
  String.raw`\byouth (sports|soccer|basketball|baseball|softball|league|orchestra|choir|program|theat|symphony|art)`,
  String.raw`\bgrades? (k|pre-?k|\d{1,2})\b`,
].join('|'), 'i')
const KIDS_IN_TITLE = /\b(kids?|children|child|teens?|youth|family (day|fun|night|program|storytime|concert|workshop|festival|movie))\b/i
const NOT_KIDS_PHRASE = /\bkids?\s+(free|under|eat|get in|\d)|\bchild ?care (provided|available)\b/gi
const ADULTS_ONLY = /\badults? only\b|\bfor adults\b|\b(18|21) ?\+|\b(18|21) (and|&) (over|up|older)\b|\bgrown[- ]?ups? only\b/i
const AGES = /\bages? (\d{1,2}) ?(?:-|–|to) ?(\d{1,2})\b/i

export function looksLikeKids(title: string, text: string): boolean {
  if (ADULTS_ONLY.test(text)) return false
  const ages = text.match(AGES)
  if (ages && Number(ages[2]) <= 17) return true
  return KIDS_ANYWHERE.test(text) || KIDS_IN_TITLE.test(title.replace(NOT_KIDS_PHRASE, ''))
}

// Applies the live-music and kids rules, and music → arts.
export function finalize(categories: string, tags: string, text = '', title = ''): { categories: string; tags: string } {
  const cats = categories.split(',').filter(Boolean)
  let tagList = tags.split(',').filter(Boolean)
  if (text && looksLikeLiveMusic(text) && !tagList.includes('music')) tagList.push('music')
  if (text && looksLikeKids(title, text) && !tagList.includes('family')) tagList.push('family')
  if (text && ADULTS_ONLY.test(text)) tagList = tagList.filter(t => t !== 'family')
  if (tagList.includes('music') && !cats.includes('arts')) cats.push('arts')
  return { categories: cats.join(','), tags: tagList.join(',') }
}

// Retries with backoff when the API is busy or rate-limited.
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 5 })

// Small, cheap model: classification only. ~$0.0005 per event.
const CATEGORIZE_MODEL = 'claude-haiku-4-5-20251001'

export async function categorizeEvent(ev: {
  title: string
  description?: string | null
  organization?: string | null
  location?: string | null
  town?: string | null
}): Promise<{ categories: string; tags: string; ok: boolean; kind: EventKind }> {
  const text = `${ev.title} ${ev.description || ''}`
  try {
    const prompt = `You are categorizing a community event for a local events calendar${ev.town ? ` in ${ev.town}, CA` : ''}.

Event title: ${ev.title}
Organization: ${ev.organization || 'unknown'}
Venue: ${ev.location || 'unknown'}
Description: ${ev.description || 'No description provided'}

${categoryPromptGuide()}

${kindPromptGuide()}

Respond in this exact format:
CATEGORIES: key1,key2
TAGS: key1,key2
KIND: event`

    const response = await anthropic.messages.create({
      model: CATEGORIZE_MODEL,
      max_tokens: 80,
      messages: [{ role: 'user', content: prompt }],
    })
    await logAiUsage({ purpose: 'categorize', model: CATEGORIZE_MODEL, usage: response.usage })
    // The model's reply. Kept separate from `text` (the event's own words),
    // which the live-music rule in finalize() must check.
    const reply = response.content[0].type === 'text' ? response.content[0].text : ''
    const catMatch = reply.match(/CATEGORIES:\s*([^\n]*)/)
    const tagMatch = reply.match(/TAGS:\s*([^\n]*)/)
    const kindMatch = reply.match(/KIND:\s*([a-z]+)/i)
    return { ...finalize(cleanCategories(catMatch?.[1]), cleanTags(tagMatch?.[1]), text, ev.title || ''), ok: true, kind: cleanKind(kindMatch?.[1]) }
  } catch (err) {
    // ok: false lets callers report it instead of failing silently.
    console.error('Categorization failed for:', ev.title, err)
    return { ...finalize('community', '', text, ev.title || ''), ok: false, kind: 'event' }
  }
}

/**
 * Only the kind question (special event / ongoing class / club meeting), for events
 * already stored — Admin → Tools → "Remove classes and club meetings". ~$0.0003 each.
 */
export async function classifyKind(ev: { title: string; description?: string | null; organization?: string | null; location?: string | null }): Promise<EventKind | null> {
  try {
    const response = await anthropic.messages.create({
      model: CATEGORIZE_MODEL,
      max_tokens: 10,
      messages: [{ role: 'user', content: `A local community events calendar lists only special public events.

Event title: ${ev.title}
Organization: ${ev.organization || 'unknown'}
Venue: ${ev.location || 'unknown'}
Description: ${(ev.description || 'No description provided').slice(0, 800)}

${kindPromptGuide()}

Answer with one word: event, class, club or promo.` }],
    })
    await logAiUsage({ purpose: 'categorize', model: CATEGORIZE_MODEL, usage: response.usage })
    const reply = response.content[0].type === 'text' ? response.content[0].text : ''
    return cleanKind(reply)
  } catch (err) {
    console.error('Kind check failed for:', ev.title, err)
    return null
  }
}
