import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { findTown } from '../../../../lib/towns'
import { todayPT } from '../../../../lib/dates'
import { escapeLike } from '../../../../lib/escapeLike'

// Admin → Sources (part 1: view only). Every source for a town with its upcoming
// event counts, from the new `sources` / `event_sources` tables.
// For checking the copy: each source also gets the count the OLD way
// (events.feed_id for feeds, organization name for AI/email) so differences show.
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response

  const { town: rawTown } = await request.json().catch(() => ({}))
  const town = await findTown(rawTown)
  if (!town) return NextResponse.json({ error: `Unknown town "${rawTown}"` }, { status: 400 })
  if (!(await canManageTown(auth.admin, town.name))) return forbiddenTown(town.name)

  const { data: sources, error } = await supabaseAdmin
    .from('sources')
    .select('id, organization, method, urls, status, is_aggregator, check_every_days, last_checked_at, last_new_event_at, last_error, legacy_feed_id')
    .eq('town', town.name)
    .order('organization')
  if (error) {
    const notYet = /relation .*sources.* does not exist|Could not find the table/i.test(error.message)
    return NextResponse.json({ error: notYet ? 'The sources tables aren’t set up yet — run the part 1 SQL first.' : error.message }, { status: 500 })
  }

  const today = todayPT()

  // New way: events linked through event_sources.
  const linkedCount = async (sourceId: number, status: string) => {
    const { count } = await supabaseAdmin
      .from('event_sources')
      .select('event_id, events!inner(status, date)', { count: 'exact', head: true })
      .eq('source_id', sourceId)
      .eq('events.status', status)
      .gte('events.date', today)
    return count ?? 0
  }

  // Old way, for comparison only.
  const oldCount = async (s: { method: string; legacy_feed_id: number | null; organization: string }) => {
    let q = supabaseAdmin.from('events').select('id', { count: 'exact', head: true })
      .eq('status', 'approved').gte('date', today)
    if (s.legacy_feed_id != null) q = q.eq('feed_id', s.legacy_feed_id)
    else if (s.method === 'ai_page' || s.method === 'email') q = q.is('feed_id', null).eq('town', town.name).ilike('organization', escapeLike(s.organization))
    else return null
    const { count } = await q
    return count ?? 0
  }

  const rows = await Promise.all((sources || []).map(async s => {
    const [approved, pending, before] = await Promise.all([
      linkedCount(s.id, 'approved'), linkedCount(s.id, 'pending'), oldCount(s),
    ])
    return { ...s, upcoming: { approved, pending }, oldApproved: before }
  }))

  const totals = rows.reduce((t, r) => ({ sources: t.sources + 1, upcoming: t.upcoming + r.upcoming.approved }), { sources: 0, upcoming: 0 })
  return NextResponse.json({ town: town.name, sources: rows, totals })
}
