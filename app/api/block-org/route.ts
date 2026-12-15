import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../lib/adminAuth'
import { resolveTown } from '../../lib/towns'

// Discovery → "Block": hide an org from future Discovery runs for a town.
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response
  try {
    const body = await request.json()
    const { place_id, name, website } = body
    // Canonical town name ("novato" → "Novato"), the same value the database stores.
    const town = await resolveTown(body.town)
    if (!town) return NextResponse.json({ error: 'town required' }, { status: 400 })
    if (!(await canManageTown(auth.admin, town))) return forbiddenTown(town)

    // Blocking an org that's already blocked is fine: one row per place and town
    // (unique place_id + town), so a repeat block just succeeds.
    const { error } = place_id
      ? await supabaseAdmin.from('blocked_orgs').upsert([{ place_id, name, town, website }], { onConflict: 'place_id,town', ignoreDuplicates: true })
      : await supabaseAdmin.from('blocked_orgs').insert([{ place_id: null, name, town, website }])
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to block org' }, { status: 500 })
  }
}
