import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '../../../lib/adminAuth'
import { supabaseAdmin } from '../../../lib/supabaseAdmin'
import { categorizeEvent, cleanTags } from '../../../lib/categorize'
import { todayPT } from '../../../lib/dates'

export const maxDuration = 300

// Admin → Tools → "Re-check categories and tags".
// Re-runs the shared categorizer (app/lib/categorize.ts) on upcoming events,
// one batch per call; the page calls again with `afterId` until `done`.
//
// Safety rules:
// - Skips events a person submitted (they have a row in event_contacts):
//   their own category and tag choices are never overwritten.
// - Free, Live music, Sign-up required, Volunteer and Wellness are only ever
//   ADDED, never removed (imports set some of these from facts the AI may not
//   see, e.g. Sweetwater "No Cover").
// - Family is re-judged with the stricter rule. Tags no longer in the list
//   (e.g. "senior") are dropped.
// - If the AI call fails for an event, that event is left unchanged.
// - `apply: false` previews: nothing is saved.

const BATCH = 30
const PARALLEL = 5
const KEEP_IF_PRESENT = ['free', 'music', 'reg', 'volunteer', 'wellness']

type Row = { id: number; title: string; description: string | null; organization: string | null; location: string | null; town: string | null; category: string | null; tags: string | null }

const list = (s: string | null) => (s || '').split(',').map(x => x.trim()).filter(Boolean)
const same = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x))

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request)
  if (auth.response) return auth.response

  const body = await request.json().catch(() => ({}))
  const afterId = Number.isFinite(body.afterId) ? Number(body.afterId) : 0
  const apply = body.apply === true

  const { data: rows, error } = await supabaseAdmin
    .from('events')
    .select('id, title, description, organization, location, town, category, tags')
    .in('status', ['approved', 'pending'])
    .gte('date', todayPT())
    .gt('id', afterId)
    .order('id', { ascending: true })
    .limit(BATCH)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const events = (rows || []) as Row[]
  if (events.length === 0) return NextResponse.json({ done: true, checked: 0, changed: 0, skipped: 0, failed: 0, changes: [] })

  const { data: contacts } = await supabaseAdmin
    .from('event_contacts')
    .select('event_id')
    .in('event_id', events.map(e => e.id))
  const submittedByPerson = new Set((contacts || []).map((c: { event_id: number }) => c.event_id))

  let skipped = 0, failed = 0
  const changes: { id: number; title: string; before: { category: string; tags: string }; after: { category: string; tags: string } }[] = []

  async function check(ev: Row) {
    if (submittedByPerson.has(ev.id)) { skipped++; return }
    const res = await categorizeEvent({
      title: ev.title, description: ev.description, organization: ev.organization,
      location: ev.location, town: ev.town,
    })
    if (!res.ok) { failed++; return }

    const oldCats = list(ev.category)
    const oldTags = list(ev.tags)
    const newCats = list(res.categories)
    const newTags = list(res.tags)
    for (const t of oldTags) if (KEEP_IF_PRESENT.includes(t) && !newTags.includes(t)) newTags.push(t)
    const finalTags = list(cleanTags(newTags.join(',')))
    if (finalTags.includes('music') && !newCats.includes('arts')) newCats.push('arts')

    if (same(oldCats, newCats) && same(oldTags, finalTags)) return
    const after = { category: newCats.join(','), tags: finalTags.join(',') }
    if (apply) {
      const { error: upErr } = await supabaseAdmin.from('events').update(after).eq('id', ev.id)
      if (upErr) { failed++; return }
    }
    changes.push({ id: ev.id, title: ev.title, before: { category: oldCats.join(','), tags: oldTags.join(',') }, after })
  }

  for (let i = 0; i < events.length; i += PARALLEL) {
    await Promise.all(events.slice(i, i + PARALLEL).map(check))
  }

  return NextResponse.json({
    done: events.length < BATCH,
    lastId: events[events.length - 1].id,
    checked: events.length, changed: changes.length, skipped, failed,
    changes,
  })
}
