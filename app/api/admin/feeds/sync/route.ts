import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { resolveTown } from '../../../../lib/towns'
import { syncFeed } from '../../../../lib/sourceActions'

// Admin → Import → Connected feeds → "Sync now".
// Re-imports one connected feed right away, using the URL and organization it
// was connected with — the same import the daily sync runs (api/sync-feeds).
// Works on paused feeds too: an explicit click is a one-off sync, not a resume.
export const maxDuration = 300   // room for up to 40 event pages (Hobby-plan limit)

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response

  const { id } = await request.json().catch(() => ({}))
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })

  const { data: feed, error: feedError } = await supabaseAdmin
    .from('ical_feeds')
    .select('id, organization, url, town')
    .eq('id', id)
    .single()
  if (feedError || !feed) return NextResponse.json({ error: 'Feed not found' }, { status: 404 })

  const town = (await resolveTown(feed.town)) || feed.town
  if (!(await canManageTown(auth.admin, town))) return forbiddenTown(town)

  const result = await syncFeed(feed, town)
  return NextResponse.json(result.body, { status: result.status })
}
