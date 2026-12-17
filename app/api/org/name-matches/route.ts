import { NextRequest, NextResponse } from 'next/server'
import { publicReader } from '../../../lib/publicReader'

// Organization sign-up: names of organizations with approved events that match what
// the person typed, split into ones not yet claimed and ones that already have an
// account. Replaces direct database reads from the sign-up page (Dec 17, 2026).
// GET /api/org/name-matches?q=Mill%20Valley%20Lib

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') || '').trim().slice(0, 80)
  if (q.length < 3) return NextResponse.json({ unclaimed: [], claimed: [] })
  const like = `%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`
  const { data: events } = await publicReader.from('events')
    .select('organization').eq('status', 'approved').ilike('organization', like).limit(500)
  const names = [...new Set((events || []).map(e => e.organization).filter(Boolean))] as string[]
  if (!names.length) return NextResponse.json({ unclaimed: [], claimed: [] })
  const { data: orgs } = await publicReader.from('organizations').select('name').not('user_id', 'is', null).in('name', names)
  const claimed = new Set((orgs || []).map(o => String(o.name).toLowerCase()))
  return NextResponse.json({
    unclaimed: names.filter(n => !claimed.has(n.toLowerCase())),
    claimed: names.filter(n => claimed.has(n.toLowerCase())),
  })
}
