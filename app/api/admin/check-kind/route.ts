import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '../../../lib/adminAuth'
import { supabaseAdmin } from '../../../lib/supabaseAdmin'
import { todayPT } from '../../../lib/dates'
import { classifyKind } from '../../../lib/categorize'
import { notSpecialNote } from '../../../lib/moderation'

export const maxDuration = 300

// Admin → Tools → "Remove classes and club meetings" (Dec 16, 2026). Townstir lists
// special public events; this finds upcoming events that are ongoing classes (fitness,
// recreation classes, courses, leagues, camps) or club/troop meetings and, on Apply,
// rejects them (they stay under Admin → Rejected). New imports already do this on arrival.
// One batch per call; the page calls again with `afterId` until `done`. Events a person
// submitted are never changed.

const BATCH = 30
const PARALLEL = 6

type Row = { id: number; title: string; description: string | null; organization: string | null; location: string | null; date: string; town: string | null }

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request)
  if (auth.response) return auth.response

  const body = await request.json().catch(() => ({}))
  const afterId = Number.isFinite(body.afterId) ? Number(body.afterId) : 0
  const apply = body.apply === true

  const { data: rows, error } = await supabaseAdmin
    .from('events')
    .select('id, title, description, organization, location, date, town')
    .in('status', ['approved', 'pending'])
    .gte('date', todayPT())
    .gt('id', afterId)
    .order('id', { ascending: true })
    .limit(BATCH)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const events = (rows || []) as Row[]
  if (!events.length) return NextResponse.json({ done: true, checked: 0, changed: 0, skipped: 0, changes: [] })

  const { data: contacts } = await supabaseAdmin.from('event_contacts').select('event_id').in('event_id', events.map(e => e.id))
  const byPerson = new Set((contacts || []).map((c: { event_id: number }) => c.event_id))

  let skipped = 0
  const changes: { id: number; title: string; date: string; organization: string; town: string; kind: string }[] = []
  async function check(ev: Row) {
    if (byPerson.has(ev.id)) { skipped++; return }
    const kind = await classifyKind(ev)
    if (kind !== 'class' && kind !== 'club' && kind !== 'promo') return
    if (apply) {
      const { error: upErr } = await supabaseAdmin.from('events')
        .update({ status: 'rejected', rejected_note: notSpecialNote(kind), review_reason: null }).eq('id', ev.id)
      if (upErr) { skipped++; return }
    }
    changes.push({ id: ev.id, title: ev.title, date: ev.date, organization: ev.organization || '', town: ev.town || '', kind })
  }
  for (let i = 0; i < events.length; i += PARALLEL) await Promise.all(events.slice(i, i + PARALLEL).map(check))

  return NextResponse.json({
    done: events.length < BATCH,
    lastId: events[events.length - 1].id,
    checked: events.length, changed: changes.length, skipped,
    changes,
  })
}
