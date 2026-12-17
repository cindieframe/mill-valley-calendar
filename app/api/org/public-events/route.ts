import { NextRequest, NextResponse } from 'next/server'
import { publicReader } from '../../../lib/publicReader'
import { todayPT } from '../../../lib/dates'

// Upcoming approved events of one organization, for its public profile page
// (app/org/[slug]). Replaces a direct database read from the browser (Dec 17, 2026).
// GET /api/org/public-events?name=Mill%20Valley%20Library

export async function GET(request: NextRequest) {
  const name = (request.nextUrl.searchParams.get('name') || '').trim().slice(0, 200)
  if (!name) return NextResponse.json({ events: [] })
  const { data, error } = await publicReader.from('events')
    .select('id, title, date, time, end_time, location, address, description, category, tags, cost, website, image_url, town, organization')
    .eq('status', 'approved').eq('organization', name).gte('date', todayPT())
    .order('date', { ascending: true }).limit(200)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ events: data || [] }, { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=600' } })
}
