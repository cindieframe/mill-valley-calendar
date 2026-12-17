import type { MetadataRoute } from 'next'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

const SITE = 'https://www.townstir.com'

// Rebuilt at most hourly so new events and towns show up without a deploy.
export const revalidate = 3600

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Upcoming events only: past event pages stay up (they say "This event has passed")
  // but aren't offered to Google as new pages. Paged — the API returns 1000 rows at most.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const events: { id: number; last_verified_at: string | null }[] = []
  for (let from = 0; from < 20000; from += 1000) {
    const { data } = await supabase.from('events').select('id, last_verified_at')
      .eq('status', 'approved').gte('date', today).order('id').range(from, from + 999)
    events.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  const { data: towns } = await supabase.from('towns').select('slug')

  const townSlugs = new Set<string>(['marin', ...(towns || []).map(t => t.slug).filter(Boolean)])
  const townUrls: MetadataRoute.Sitemap = [...townSlugs].flatMap(slug => [
    { url: `${SITE}/${slug}`, changeFrequency: 'daily' as const, priority: 0.9 },
    { url: `${SITE}/${slug}/today`, changeFrequency: 'daily' as const, priority: 0.8 },
    { url: `${SITE}/${slug}/this-weekend`, changeFrequency: 'daily' as const, priority: 0.8 },
  ])

  const eventUrls: MetadataRoute.Sitemap = events.map(ev => ({
    url: `${SITE}/event/${ev.id}`,
    // Only claim a modification date we actually know.
    ...(ev.last_verified_at ? { lastModified: ev.last_verified_at } : {}),
    changeFrequency: 'weekly',
    priority: 0.7,
  }))

  return [
    { url: SITE, lastModified: new Date(), changeFrequency: 'daily', priority: 1.0 },
    ...townUrls,
    // /volunteering left out while that board is hidden (Dec 2026).
    ...eventUrls,
  ]
}
