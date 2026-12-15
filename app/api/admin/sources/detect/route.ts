import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '../../../../lib/adminAuth'
import { detectSource } from '../../../../lib/detectSource'

// Sources → Add source and Discover → Find events: shows the best way to read an
// organization's events (feed, WordPress, Squarespace, page data, or AI) before
// anything is added. Looks only — saves nothing, no AI. Body: { url }
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response
  const { url, organization, town } = await request.json().catch(() => ({}))
  if (typeof url !== 'string' || !url.trim()) return NextResponse.json({ error: 'url required' }, { status: 400 })
  const withScheme = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`
  const result = await detectSource(withScheme, {
    orgName: typeof organization === 'string' ? organization : undefined,
    town: typeof town === 'string' ? town : undefined,
  })
  if (!result.ok) return NextResponse.json({ error: result.problem }, { status: 422 })
  return NextResponse.json(result)
}
