import { NextRequest, NextResponse } from 'next/server'
import { importFeed } from '../../lib/importFeed'
import { requireOrgOrAdmin, canManageTown, forbiddenTown } from '../../lib/adminAuth'
import { resolveTown } from '../../lib/towns'

const MAX_BYTES = 3_000_000

// Admin → Import → iCal tab → "Upload .ics file". For sites that block
// Townstir's server (e.g. mvhistory.org): the admin downloads the calendar
// file in their browser and uploads it. Same import rules as a feed, but no
// automatic sync — re-upload to pick up new events.
// Allowed: an admin who manages the town, or an org account (its own name/town).
export async function POST(request: NextRequest) {
  const { icsText, organization, website, town: rawTown } = await request.json().catch(() => ({}))
  if (typeof icsText !== 'string' || !icsText || !organization) {
    return NextResponse.json({ error: 'Choose a calendar file and enter the organization name.' }, { status: 400 })
  }
  if (icsText.length > MAX_BYTES) {
    return NextResponse.json({ error: 'That file is too large (3 MB limit).' }, { status: 400 })
  }

  const auth = await requireOrgOrAdmin(request, organization)
  if (auth.response) return auth.response

  let town: unknown = rawTown
  let orgName: string = organization
  if (auth.admin) {
    const resolved = await resolveTown(rawTown)
    if (resolved && !(await canManageTown(auth.admin, resolved))) return forbiddenTown(resolved)
  } else {
    if (!auth.org.town) {
      return NextResponse.json({ error: 'Your organization has no town set. Contact townstir.admin@gmail.com.' }, { status: 400 })
    }
    town = auth.org.town
    orgName = auth.org.name
  }

  const site = typeof website === 'string' && /^https?:\/\//i.test(website.trim()) ? website.trim() : ''
  const result = await importFeed({ feedUrl: site, organization: orgName, town, fileText: icsText })
  return NextResponse.json(result.body, { status: result.status })
}
