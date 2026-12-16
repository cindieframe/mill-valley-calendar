import Anthropic from '@anthropic-ai/sdk'
import { logAiUsage } from './aiUsage'
import { supabaseAdmin as supabase } from './supabaseAdmin'

// Who is really putting on an event listed by an aggregator — a chamber of
// commerce, Patch, a city calendar that also lists library and business events.
// The event is credited to that host (events.organization); the aggregator is kept
// as events.listed_by ("via Mill Valley Chamber" on the event page). Server-only.
//
// In order: the source's own organizer field (iCal ORGANIZER, WordPress organizer,
// the AI page reader) → a small AI call (Haiku, a fraction of a cent) that reads the
// title and description ("Christmas Eve Dinner at Pelican Inn" → Pelican Inn;
// "Chamber Music Marin: Holiday Concert" → Chamber Music Marin; "ART EXHIBIT: …" → none).
// A word-list rule for "Org: title" prefixes was tried and dropped (Dec 16): it rejected
// "Chamber Music Marin" and accepted "Met Opera". null = keep the aggregator.

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
const HOST_MODEL = 'claude-haiku-4-5-20251001'

/** ORGANIZER;CN="Pelican Inn":mailto:… → "Pelican Inn" (from a raw iCal event block). */
export function icalOrganizer(block: string): string | null {
  const m = block.match(/ORGANIZER[^\r\n]*?CN=(?:"([^"]+)"|([^;:\r\n]+))/i)
  const name = (m?.[1] || m?.[2] || '').replace(/\\,/g, ',').trim()
  return name && !/@/.test(name) ? name : null
}

// Organizations Townstir already lists in a town (its sources), so the AI answers
// "San Rafael Public Library" rather than the branch "Downtown Library". Cached per
// town for 10 minutes (one import run or one cleanup batch).
const knownCache = new Map<string, { names: string[]; at: number }>()
async function knownOrgs(town: string | null | undefined, listedBy: string): Promise<string[]> {
  if (!town) return []
  const hit = knownCache.get(town)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.names.filter(n => n.toLowerCase() !== listedBy.toLowerCase())
  const { data } = await supabase.from('sources').select('organization, is_aggregator').eq('town', town)
  const names = [...new Set((data || []).filter((s: { is_aggregator: boolean }) => !s.is_aggregator).map((s: { organization: string }) => s.organization))].sort()
  knownCache.set(town, { names, at: Date.now() })
  return names.filter(n => n.toLowerCase() !== listedBy.toLowerCase())
}

async function hostByAi(p: { title: string; description?: string | null; location?: string | null; address?: string | null; listedBy: string; sourceId?: number | null; town?: string | null }): Promise<string | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null
  const known = await knownOrgs(p.town, p.listedBy)
  const knownBlock = known.length ? `
Organizations already on the calendar in ${p.town}: ${known.slice(0, 150).join('; ')}.
If the host is one of these — or a branch, room or building of one ("Downtown Library" is part of "San Rafael Public Library") — answer with that name exactly as written here.
` : ''
  const prompt = `An event calendar run by "${p.listedBy}" lists events put on by other organizations and local businesses.
Who is putting on this event? Answer with the name of that organization or business only — a proper name, as written in the listing (e.g. "Pelican Inn", "Mill Valley Public Library", "Chamber Music Marin").
A title like "Org Name: event" usually names the host ("Chamber Music Marin: Holiday Concert" → Chamber Music Marin), but not when the prefix is a kind of event or a performer/broadcast ("ART EXHIBIT: …", "Met Opera: …") — then look for the venue or business hosting it.
Answer NONE if it is "${p.listedBy}" itself, or if no host is named.
${knownBlock}
Title: ${p.title}
Place: ${[p.location, p.address].filter(Boolean).join(', ') || '(not given)'}
Description: ${(p.description || '').slice(0, 800) || '(none)'}

Answer with the name or NONE, nothing else.`
  try {
    const res = await anthropic.messages.create({ model: HOST_MODEL, max_tokens: 30, messages: [{ role: 'user', content: prompt }] })
    await logAiUsage({ purpose: 'host', model: HOST_MODEL, usage: res.usage, sourceId: p.sourceId })
    const text = res.content[0]?.type === 'text' ? res.content[0].text.trim().replace(/^["']|["'.]$/g, '') : ''
    if (!text || /^none$/i.test(text) || text.length > 80 || text.toLowerCase() === p.listedBy.toLowerCase()) return null
    // Use the calendar's own spelling of a known organization.
    return known.find(n => n.toLowerCase() === text.toLowerCase()) || text
  } catch (err) {
    console.warn('Host lookup failed:', err)
    return null
  }
}

/** The real host of an aggregator's event, or null to keep the aggregator as the organization. */
export async function resolveHost(p: {
  title: string
  description?: string | null
  location?: string | null
  address?: string | null
  organizer?: string | null       // from the source's own data (iCal ORGANIZER, WordPress organizer, AI reading)
  listedBy: string
  sourceId?: number | null
  town?: string | null             // to prefer names of organizations already on the calendar there
}): Promise<string | null> {
  const organizer = (p.organizer || '').trim()
  if (organizer && organizer.toLowerCase() !== p.listedBy.toLowerCase()) return organizer
  return hostByAi(p)
}
