import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../lib/adminAuth'
import { resolveTown } from '../../lib/towns'
import { escapeLike } from '../../lib/escapeLike'

// Admin → Import → AI tab → Saved Sources → "Stop AI source".
// Stops AI extraction for an organization: clears its source pages
// (website_url + extra_urls), which is what lists it under Saved Sources.
// The organization itself, its login, and its events all stay. Its site is
// kept in `website` so Discovery still recognizes it.
// (This used to delete the whole organizations row; Remove org under
// Organizations is the way to remove an organization entirely.)
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response
  try {
    const { id } = await request.json()
    if (!id) return NextResponse.json({ error: 'No id provided' }, { status: 400 })

    const { data: org } = await supabaseAdmin
      .from('organizations')
      .select('id, name, town, website, website_url')
      .eq('id', id)
      .maybeSingle()
    if (!org) return NextResponse.json({ error: 'Source not found' }, { status: 404 })
    if (!(await canManageTown(auth.admin, org.town))) return forbiddenTown(org.town)

    const { error } = await supabaseAdmin
      .from('organizations')
      .update({
        website_url: null,
        extra_urls: [],
        ...(org.website ? {} : { website: org.website_url }),
      })
      .eq('id', id)

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Remove its page-reading row from the Sources list; events stay.
    const town = (await resolveTown(org.town)) || org.town
    await supabaseAdmin.from('sources').delete().eq('method', 'ai_page').eq('town', town).ilike('organization', escapeLike(org.name))

    return NextResponse.json({ success: true, name: org.name })
  } catch {
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  }
}
