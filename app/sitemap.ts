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
  const [{ data: events }, { data: towns }] = await Promise.all([
    supabase.from('events').select('id, last_verified_at').eq('status', 'approved'),
    supabase.from('towns').select('slug'),
  ])

  const townSlugs = new Set<string>(['marin', ...(towns || []).map(t => t.slug).filter(Boolean)])
  const townUrls: MetadataRoute.Sitemap = [...townSlugs].flatMap(slug => [
    { url: `${SITE}/${slug}`, changeFrequency: 'daily' as const, priority: 0.9 },
    { url: `${SITE}/${slug}/today`, changeFrequency: 'daily' as const, priority: 0.8 },
    { url: `${SITE}/${slug}/this-weekend`, changeFrequency: 'daily' as const, priority: 0.8 },
  ])

  const eventUrls: MetadataRoute.Sitemap = (events || []).map(ev => ({
    url: `${SITE}/event/${ev.id}`,
    // Only claim a modification date we actually know.
    ...(ev.last_verified_at ? { lastModified: ev.last_verified_at } : {}),
    changeFrequency: 'weekly',
    priority: 0.7,
  }))

  return [
    { url: SITE, lastModified: new Date(), changeFrequency: 'daily', priority: 1.0 },
    ...townUrls,
    { url: `${SITE}/volunteering`, changeFrequency: 'weekly', priority: 0.6 },
    ...eventUrls,
  ]
}
