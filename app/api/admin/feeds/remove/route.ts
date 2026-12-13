import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { resolveTown } from '../../../../lib/towns'
import { removeFeed } from '../../../../lib/sourceActions'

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

  const result = await removeFeed(id)
  if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })
  return NextResponse.json({ success: true, organization: feed.organization, eventsDeleted: result.eventsDeleted, eventsKept: result.eventsKept })
}
