import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { resolveTown } from '../../../../lib/towns'

// Disconnects a feed and deletes the events only it listed.
// Events another source also lists (event_sources) are kept and unlinked from
// this feed — removing one source never deletes another source's events.
// rejected_uids is left untouched: reconnecting the feed later brings back
// its events, while anything an admin rejected stays rejected.
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response

  const { id } = await request.json()
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  const { data: feed, error: feedError } = await supabaseAdmin
    .from('ical_feeds')
    .select('id, organization, town')
    .eq('id', id)
    .single()
  if (feedError || !feed) return NextResponse.json({ error: 'Feed not found' }, { status: 404 })

  const town = (await resolveTown(feed.town)) || feed.town
  if (!(await canManageTown(auth.admin, town))) return forbiddenTown(town)

  // This feed's row in `sources` (none if the part 1 SQL hasn't been run).
  const { data: source } = await supabaseAdmin.from('sources').select('id').eq('legacy_feed_id', id).maybeSingle()

  const { data: feedEvents, error: listError } = await supabaseAdmin.from('events').select('id').eq('feed_id', id)
  if (listError) return NextResponse.json({ error: listError.message }, { status: 500 })
  const ids = (feedEvents || []).map(e => e.id)

  // Which of them another source also lists.
  const shared = new Set<number>()
  if (source && ids.length) {
    for (let i = 0; i < ids.length; i += 200) {
      const { data: links } = await supabaseAdmin
        .from('event_sources')
        .select('event_id')
        .in('event_id', ids.slice(i, i + 200))
        .neq('source_id', source.id)
      for (const l of links || []) shared.add(l.event_id)
    }
  }
  const toDelete = ids.filter(e => !shared.has(e))
  const toKeep = ids.filter(e => shared.has(e))

  // Events first: if this fails the feed stays connected and nothing is half-removed.
  let deleted = 0
  for (let i = 0; i < toDelete.length; i += 200) {
    const { count, error } = await supabaseAdmin.from('events').delete({ count: 'exact' }).in('id', toDelete.slice(i, i + 200))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    deleted += count ?? 0
  }
  for (let i = 0; i < toKeep.length; i += 200) {
    await supabaseAdmin.from('events').update({ feed_id: null }).in('id', toKeep.slice(i, i + 200))
  }

  const { error: deleteError } = await supabaseAdmin.from('ical_feeds').delete().eq('id', id)
  if (deleteError) return NextResponse.json({ error: deleteError.message }, { status: 500 })
  if (source) await supabaseAdmin.from('sources').delete().eq('id', source.id)   // its event links go with it

  return NextResponse.json({ success: true, organization: feed.organization, eventsDeleted: deleted, eventsKept: toKeep.length })
}
