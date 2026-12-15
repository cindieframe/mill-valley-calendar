import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { findTown } from '../../../../lib/towns'
import { todayPT } from '../../../../lib/dates'
import { aiBudget } from '../../../../lib/aiUsage'

// Admin → Sources: every source for a town with its upcoming event counts
// (from `sources` / `event_sources`). Buttons: api/admin/sources/action.
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response

  const { town: rawTown } = await request.json().catch(() => ({}))
  const town = await findTown(rawTown)
  if (!town) return NextResponse.json({ error: `Unknown town "${rawTown}"` }, { status: 400 })
  if (!(await canManageTown(auth.admin, town.name))) return forbiddenTown(town.name)

  const { data: sources, error } = await supabaseAdmin
    .from('sources')
    .select('id, organization, method, urls, status, trusted, is_aggregator, check_every_days, last_checked_at, last_new_event_at, last_error, note, legacy_feed_id')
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

  // Quiet AI pages (no event-like change for 14 days) are checked every 3 days
  // (SQL source_check_days, migration 2026-12-14).
  const { data: pages } = await supabaseAdmin
    .from('source_pages')
    .select('source_id, last_changed_at')
    .in('source_id', (sources || []).map(s => s.id))
  const lastChange = new Map<number, string>()
  for (const p of pages || []) {
    if (p.last_changed_at && (!lastChange.has(p.source_id) || p.last_changed_at > lastChange.get(p.source_id)!)) lastChange.set(p.source_id, p.last_changed_at)
  }
  const quietBefore = new Date(Date.now() - 14 * 86400_000).toISOString()

  const rows = await Promise.all((sources || []).map(async s => {
    const [approved, pending] = await Promise.all([linkedCount(s.id, 'approved'), linkedCount(s.id, 'pending')])
    const changed = lastChange.get(s.id) ?? null
    const quiet = s.method === 'ai_page' && !!changed && changed < quietBefore
    return { ...s, upcoming: { approved, pending }, quiet, check_every_days: quiet ? Math.max(s.check_every_days, 3) : s.check_every_days }
  }))

  const totals = rows.reduce((t, r) => ({ sources: t.sources + 1, upcoming: t.upcoming + r.upcoming.approved }), { sources: 0, upcoming: 0 })

  // Automatic checks (all towns): AI spending this month and the last run.
  const [budget, lastRun] = await Promise.all([
    aiBudget(),
    supabaseAdmin.from('app_settings').select('value').eq('key', 'checks_last_run').maybeSingle().then(r => r.data?.value ?? null),
  ])
  const checks = {
    ai: budget ? { spent: round2(budget.spent), inFlight: round2(budget.inFlight), cap: budget.cap } : null,
    lastRunAt: lastRun?.at ?? null,
    lastRunProblems: (lastRun?.checked?.problems ?? []).slice(0, 3),
  }
  return NextResponse.json({ town: town.name, sources: rows, totals, checks })
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
