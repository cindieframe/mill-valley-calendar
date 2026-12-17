import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '../../../lib/adminAuth'
import { supabaseAdmin } from '../../../lib/supabaseAdmin'
import { todayPT } from '../../../lib/dates'
import { splitVenue } from '../../../lib/eventPlace'
import { resolveHost } from '../../../lib/eventHost'
import { loadTownDirectory, locateAddress } from '../../../lib/approval'
import { findVenueAddress, resetVenueLookups } from '../../../lib/venueLookup'

export const maxDuration = 300

// Admin → Tools → "Clean up venues and hosts" (Dec 16, 2026). One batch per call;
// the page calls again with `afterId` until `done`. `apply: false` previews only.
//
// For upcoming events (approved and pending):
// - Venue name vs. street address, split and tidied (app/lib/eventPlace.ts) — new
//   imports do this already; this fixes events stored before.
// - Events from a source that lists other organizations' events (sources.is_aggregator)
//   and still credited to it → credited to the real host (app/lib/eventHost.ts), the
//   aggregator kept as listed_by. Older AI-read aggregator events already name the
//   host in extracted_organizer — used as is, no AI call.
// - Events a person submitted (event_contacts) are never changed.
// - If the host can't be told, the event keeps its organization.
// - Dec 17: events filed in the wrong town move to the town their address or venue
//   is in (a venue named without a town is looked up once — app/lib/venueLookup.ts),
//   e.g. One Tam's walks at Hal Brown Park (Kentfield → Larkspur).

const BATCH = 30
const PARALLEL = 5

type Row = {
  id: number; title: string; description: string | null; location: string | null; address: string | null
  organization: string | null; listed_by: string | null; is_aggregator: boolean | null; extracted_organizer: string | null
  town: string | null
}
type Change = {
  id: number; title: string
  before: { location: string; address: string; organization: string; town: string }
  after: { location: string; address: string; organization: string; listedBy: string | null; town: string }
}

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request)
  if (auth.response) return auth.response

  const body = await request.json().catch(() => ({}))
  const afterId = Number.isFinite(body.afterId) ? Number(body.afterId) : 0
  const apply = body.apply === true

  const { data: rows, error } = await supabaseAdmin
    .from('events')
    .select('id, title, description, location, address, organization, listed_by, is_aggregator, extracted_organizer, town')
    .in('status', ['approved', 'pending'])
    .gte('date', todayPT())
    .gt('id', afterId)
    .order('id', { ascending: true })
    .limit(BATCH)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const events = (rows || []) as Row[]
  if (!events.length) return NextResponse.json({ done: true, checked: 0, changed: 0, skipped: 0, changes: [] })

  const ids = events.map(e => e.id)
  const [{ data: contacts }, { data: links }] = await Promise.all([
    supabaseAdmin.from('event_contacts').select('event_id').in('event_id', ids),
    supabaseAdmin.from('event_sources').select('event_id, source_id, sources(organization, is_aggregator)').in('event_id', ids),
  ])
  const byPerson = new Set((contacts || []).map((c: { event_id: number }) => c.event_id))
  // event id → the aggregator source that lists it (if any)
  const aggregatorOf = new Map<number, { name: string; sourceId: number }>()
  for (const l of (links || []) as any[]) {
    const src = Array.isArray(l.sources) ? l.sources[0] : l.sources
    if (src?.is_aggregator) aggregatorOf.set(l.event_id, { name: src.organization, sourceId: l.source_id })
  }

  let skipped = 0
  const changes: Change[] = []
  const directory = await loadTownDirectory()
  resetVenueLookups()

  async function check(ev: Row) {
    if (byPerson.has(ev.id)) { skipped++; return }
    const place = splitVenue(ev.location, ev.address)

    // Who really puts it on?
    let organization = ev.organization || ''
    let listedBy = ev.listed_by
    const agg = aggregatorOf.get(ev.id)
    const listedByAggregator = !listedBy && (
      (agg && agg.name.toLowerCase() === organization.toLowerCase()) ||
      (ev.is_aggregator && ev.extracted_organizer)
    )
    if (listedByAggregator) {
      const host = ev.extracted_organizer && ev.extracted_organizer.toLowerCase() !== organization.toLowerCase()
        ? ev.extracted_organizer
        : await resolveHost({ title: ev.title, description: ev.description, ...place, listedBy: organization, sourceId: agg?.sourceId, town: ev.town })
      if (host) { listedBy = organization; organization = host }
    }

    // Which town is it really in?
    let town = ev.town || ''
    let where = locateAddress(directory, place.address, place.location)
    if (!where.town && !where.place) {
      const lookedUp = await findVenueAddress(directory, place)
      if (lookedUp) {
        where = locateAddress(directory, lookedUp)
        if (where.town && !place.address) place.address = lookedUp
      }
    }
    if (where.town && where.town !== town) town = where.town

    const same = place.location === (ev.location || '') && place.address === (ev.address || '') &&
      organization === (ev.organization || '') && listedBy === ev.listed_by && town === (ev.town || '')
    if (same) return

    if (apply) {
      const update: Record<string, unknown> = { location: place.location, address: place.address }
      if (town !== (ev.town || '')) update.town = town
      if (organization !== ev.organization) Object.assign(update, { organization, listed_by: listedBy, extracted_organizer: organization, is_aggregator: true })
      const { error: upErr } = await supabaseAdmin.from('events').update(update).eq('id', ev.id)
      if (upErr) { skipped++; return }
    }
    changes.push({
      id: ev.id, title: ev.title,
      before: { location: ev.location || '', address: ev.address || '', organization: ev.organization || '', town: ev.town || '' },
      after: { location: place.location, address: place.address, organization, listedBy, town },
    })
  }

  for (let i = 0; i < events.length; i += PARALLEL) await Promise.all(events.slice(i, i + PARALLEL).map(check))

  return NextResponse.json({
    done: events.length < BATCH,
    lastId: events[events.length - 1].id,
    checked: events.length, changed: changes.length, skipped,
    changes,
  })
}
