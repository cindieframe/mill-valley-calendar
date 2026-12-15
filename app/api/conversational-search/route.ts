import { NextRequest, NextResponse } from 'next/server'
import { todayPT, addDays, dayOfWeek } from '../../lib/dates'
import Anthropic from '@anthropic-ai/sdk'
import { logAiUsage } from '../../lib/aiUsage'

const client = new Anthropic()


function getDateContext() {
  // Pacific calendar dates — the server runs in UTC.
  const today = todayPT()
  const day = dayOfWeek(today)
  const satOffset = day === 0 ? -1 : (6 - day + 7) % 7
  const sat = addDays(today, satOffset)
  const sun = addDays(today, satOffset + 1)
  return {
    today,
    tomorrow: addDays(today, 1),
    thisWeekendSat: sat,
    thisWeekendSun: sun,
    nextWeekendSat: addDays(sat, 7),
    nextWeekendSun: addDays(sun, 7),
    thisWeekEnd: addDays(today, 7 - day),
  }
}

export async function POST(req: NextRequest) {
  let query = ''
  try {
    const body = await req.json()
    query = body.query
    if (!query) return NextResponse.json({ error: 'No query' }, { status: 400 })

    const dates = getDateContext()

    const systemPrompt = `You are a search assistant for Townstir, a community events calendar for Mill Valley, CA.
Today's date is ${dates.today}.

Given a natural language search query, extract structured search filters as JSON.

Available categories (use the key values only):
- outdoors (Outdoors, Sports & Movement — hiking, running, biking, yoga, fitness, swimming, sports, trails, nature, movement, exercise, dance, martial arts, tai chi, pilates)
- arts (Arts & Performances — music, concerts, bands, live music, theater, theatre, dance performance, art, gallery, film, movies, opera, symphony, choir, singing, poetry, readings, comedy, improv, storytelling, crafts, painting, drawing, sculpture, photography)
- food (Food, Drink & Social — dinner, lunch, brunch, wine, beer, cocktails, tasting, restaurant, food, cooking, baking, mixology, happy hour, social, networking, meetup, gathering)
- community (Volunteer & Community — volunteer, cleanup, donation, fundraiser, charity, community service, activism, advocacy, neighborhood, civic, environmental, gardening, stewardship)
- family (Family & Youth — kids, children, toddler, baby, infant, family, storytime, youth, teen, teenager, after school, summer camp, field trip, playground)
- classes (Classes & Lectures — class, workshop, seminar, lecture, course, lesson, training, tutorial, talk, presentation, panel, discussion, demonstration, learn, education, certification)
- gov (Local Government — city council, town hall, planning commission, board meeting, government, public hearing, zoning, elections, vote, mayor, supervisor)

Available tags (use the key values only):
- free (free, no cost, no charge, complimentary)
- family (family-friendly, all ages, kids welcome, family event)
- wellness (health, wellness, mental health, meditation, mindfulness, healing, therapy)
- reg (registration required, RSVP, ticketed, reserve, sign up)

Date reference:
- today = ${dates.today}
- tomorrow = ${dates.tomorrow}
- tonight = ${dates.today}
- this evening = ${dates.today}
- this morning = ${dates.today}
- this afternoon = ${dates.today}
- this weekend = ${dates.thisWeekendSat} to ${dates.thisWeekendSun}
- next weekend = ${dates.nextWeekendSat} to ${dates.nextWeekendSun}
- this week = ${dates.today} to ${dates.thisWeekEnd}

Respond ONLY with a valid JSON object, no explanation, no markdown. Use this exact shape:
{
  "cats": [],
  "tags": [],
  "dateFrom": null,
  "dateTo": null,
  "keyword": ""
}

Rules:
- cats: array of matching category keys, or empty array
- tags: array of matching tag keys, or empty array  
- dateFrom / dateTo: YYYY-MM-DD strings or null
- keyword: any specific remaining search term not covered by cats/tags/dates (e.g. a specific band name, venue, or topic). Keep this SHORT — 1-3 words max. If the category mapping already covers the concept, leave keyword empty.
- When in doubt about category, include it — it's better to show more results than none
- If query mentions a specific named event or performer, put that name in keyword
- "kids", "children", "toddler", "baby" -> add "family" tag AND "family" category
- "free" -> add "free" tag
- "music", "concert", "band", "live music", "singer", "musician", "orchestra", "symphony", "choir", "jazz", "opera", "acoustic" -> DO NOT set cats. Set tags = ["music"]. Set keyword = the most specific music term from the query (e.g. "music", "concert", "jazz", "band")
- "hike", "hiking", "trail" -> "outdoors" category AND keyword = "hike" or "trail"
- "yoga", "pilates", "tai chi" -> "outdoors" category AND keyword = the specific activity
- "painting", "drawing", "sculpture", "pottery", "ceramics" -> "arts" category AND keyword = the specific activity
- "book club", "book" -> "classes" category AND keyword = "book"
- "cooking", "baking" -> "food" category AND keyword = "cooking" or "baking"- "hike", "run", "trail", "bike", "swim", "sport" -> "outdoors" category
- "dinner", "wine", "beer", "tasting", "restaurant", "brunch" -> "food" category
- "volunteer", "cleanup", "fundraiser" -> "community" category
- "class", "workshop", "lecture", "seminar", "talk" -> "classes" category
- "city council", "planning", "government" -> "gov" category
- If the query is vague (e.g. "fun things", "what's happening") return all empty filters and empty keyword
- "tonight", "this evening", "this morning", "this afternoon" -> dateFrom and dateTo = ${dates.today}
- Always return valid JSON even if uncertain — never return an error`

    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 200,
      system: systemPrompt,
      messages: [{ role: 'user', content: query }],
    })
    await logAiUsage({ purpose: 'search', model: 'claude-haiku-4-5-20251001', usage: response.usage })

    const raw = response.content[0].type === 'text' ? response.content[0].text : ''
    const cleaned = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim()
    const filters = JSON.parse(cleaned)
    // Events store kids' events as 'family' (app/lib/categorize.ts). Map the
    // old 'youth' key in case the model still returns it.
    if (Array.isArray(filters.cats)) {
      filters.cats = Array.from(new Set(filters.cats.map((c: string) => (c === 'youth' ? 'family' : c))))
    }

    // Safety fallback — if cats/tags/keyword all empty and no dates, 
    // use the original query as keyword so text search still runs
    const hasFilters = 
      (filters.cats?.length > 0) || 
      (filters.tags?.length > 0) || 
      filters.dateFrom || 
      filters.keyword

    if (!hasFilters) {
      filters.keyword = query.trim()
    }

    return NextResponse.json(filters)
  } catch (err) {
    console.error('Conversational search error:', err)
    // On any error, fall back to treating the whole query as a keyword
    return NextResponse.json({ 
      cats: [], 
      tags: [], 
      dateFrom: null, 
      dateTo: null, 
      keyword: query || '' 
    })
  }
}