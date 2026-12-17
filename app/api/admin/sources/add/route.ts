import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { resolveTown } from '../../../../lib/towns'
import { addSource } from '../../../../lib/sourceAdd'

// Sources → Add source and Discover → Add: adds the option the admin chose after
// "Find events" (api/admin/sources/detect).
// Body: { town, organization, method, url, website?, placeId?, isAggregator? }
export const maxDuration = 300

const METHODS = new Set(['ical', 'tribe', 'squarespace', 'jsonld', 'revize', 'bibliocommons', 'ai_page'])

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response
  const body = await request.json().catch(() => ({}))
  const { organization, method, url, website, placeId, isAggregator } = body
  const town = await resolveTown(body.town)
  if (!town) return NextResponse.json({ error: `Unknown town "${body.town}"` }, { status: 400 })
  if (!(await canManageTown(auth.admin, town))) return forbiddenTown(town)
  if (typeof organization !== 'string' || !organization.trim()) return NextResponse.json({ error: 'Organization name required' }, { status: 400 })
  if (!METHODS.has(method) || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return NextResponse.json({ error: 'method and url required' }, { status: 400 })
  }
  const result = await addSource({ town, organization, option: { method, url }, website, placeId, isAggregator: isAggregator === true })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })
  return NextResponse.json(result)
}
