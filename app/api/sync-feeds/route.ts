import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin as supabase } from '../../lib/supabaseAdmin'
import { importFeed } from '../../lib/importFeed'
import { isCronRequest } from '../../lib/adminAuth'
import { todayPT } from '../../lib/dates'

// Manual fallback only (no longer scheduled): automatic checks run through
// /api/check-sources every 15 minutes (Supabase scheduler). Imports run in
// this one function; allow the full Hobby-plan limit.
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Delete past events automatically
  const today = todayPT()
  await supabase.from('events').delete().lt('date', today)

  // Load all active iCal feeds
  const { data: feeds, error } = await supabase
    .from('ical_feeds')
    .select('id, organization, url, town')
    .eq('active', true)

  if (error || !feeds) {
    return NextResponse.json({ error: 'Failed to load feeds' }, { status: 500 })
  }

  // Load all orgs to find canonical names
  const { data: orgs } = await supabase
    .from('organizations')
    .select('name, canonical_name')

  const results = []

  for (const feed of feeds) {
    try {
      // Find canonical name for this feed's org if one exists
      const matchingOrg = orgs?.find(o =>
        o.canonical_name?.toLowerCase() === feed.organization.toLowerCase() ||
        o.name?.toLowerCase() === feed.organization.toLowerCase()
      )
      const orgNameToUse = matchingOrg?.name || feed.organization

      const { body: data } = await importFeed({
        feedUrl: feed.url,
        organization: orgNameToUse,
        town: feed.town,
      })

      // Update last_synced timestamp
      await supabase
        .from('ical_feeds')
        .update({ last_synced: new Date().toISOString() })
        .eq('id', feed.id)

      results.push({ org: orgNameToUse, imported: data.imported, skipped: data.skipped, hidden: data.hidden, restored: data.restored, descriptionsFixed: data.descriptionsFixed, descriptionsAdded: data.descriptionsAdded, descriptionsNotFound: data.descriptionsNotFound, descriptionMismatch: data.descriptionMismatch, error: data.error })
    } catch (err) {
      results.push({ org: feed.organization, error: 'Failed' })
    }
  }

  return NextResponse.json({ success: true, synced: feeds.length, results })
}