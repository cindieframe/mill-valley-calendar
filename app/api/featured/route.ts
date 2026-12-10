// app/api/featured/route.ts — GET /api/featured?town=mill-valley
// Featured-event candidates for the homepage when the visitor changes town
// (the first town is loaded on the server). Cached like the calendar pages.

import { NextResponse } from 'next/server'
import { getFeaturedCandidates, getPlace } from '../../lib/calendarData'

export async function GET(req: Request) {
  const slug = new URL(req.url).searchParams.get('town') || ''
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return NextResponse.json({ error: 'bad town' }, { status: 400 })
  try {
    const place = await getPlace(slug)
    if (!place) return NextResponse.json({ error: 'no such town' }, { status: 404 })
    const events = await getFeaturedCandidates(place)
    return NextResponse.json({ events }, { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' } })
  } catch (e) {
    console.error('featured', e)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
