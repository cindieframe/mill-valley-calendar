// app/lib/featured.ts
// Picks the four "featured" events on the homepage: events with their own
// photo first, then stock category photos; one per category where possible,
// weekend events and livelier categories first. Pure function — used on the
// server (first page load) and in the browser (after changing town or when a
// photo turns out to be unusable).

export type FeaturedCandidate = {
  id: number | string
  title: string
  date: string
  time?: string | null
  organization?: string | null
  category?: string | null
  image_url?: string | null
}
export type Featured = FeaturedCandidate & { image: string }

const SUPABASE_ASSETS = 'https://uacthqlmxhslqzddfxwt.supabase.co/storage/v1/object/public/site-assets'
export const HERO_IMAGE = `${SUPABASE_ASSETS}/aranxa-esteve-pOXHU0UEDcg-unsplash.jpg`

const CATEGORY_IMAGES: Record<string, string> = {
  outdoors:  `${SUPABASE_ASSETS}/category-outdoors-portrait.jpg`,
  arts:      `${SUPABASE_ASSETS}/category-arts-portrait.jpg`,
  food:      `${SUPABASE_ASSETS}/category-food-portrait.jpg`,
  community: `${SUPABASE_ASSETS}/category-community-portrait.jpg`,
  classes:   `${SUPABASE_ASSETS}/category-classes-portrait.jpg`,
  gov:       `${SUPABASE_ASSETS}/category-gov-portrait.jpg`,
  family:    `${SUPABASE_ASSETS}/category-family-portrait-2.jpg`,
  youth:     `${SUPABASE_ASSETS}/category-family-portrait-2.jpg`,
}

const CAT_PRIORITY = ['arts', 'outdoors', 'food', 'family', 'youth', 'community', 'classes', 'gov']
export const FEATURED_COUNT = 4

const firstCat = (ev: FeaturedCandidate) => (ev.category ? ev.category.split(',')[0].trim() : 'community')
const isWeekend = (date: string) => { const d = new Date(date + 'T12:00:00').getDay(); return d === 0 || d === 6 }
const priority = (cat: string) => { const i = CAT_PRIORITY.indexOf(cat); return i === -1 ? 99 : i }

/**
 * @param events  upcoming approved events, soonest first
 * @param townSlug  varies the stock-photo order between towns
 * @param badImages  photo URLs known to be unusable (too small, too wide, broken)
 */
export function buildFeatured(events: FeaturedCandidate[], townSlug: string, badImages: Set<string> = new Set()): Featured[] {
  const ownPhoto = (ev: FeaturedCandidate) => !!ev.image_url && !badImages.has(ev.image_url)
  const withImages = events.filter(ownPhoto)
  const usedStockCats = new Set<string>()
  const withStock: (FeaturedCandidate & { fallback: string })[] = []

  const noImage = events.filter(ev => !ownPhoto(ev)).sort((a, b) => {
    const w = (isWeekend(a.date) ? 0 : 1) - (isWeekend(b.date) ? 0 : 1)
    return w !== 0 ? w : priority(firstCat(a)) - priority(firstCat(b))
  })
  for (const ev of noImage) {
    const cat = firstCat(ev)
    if (!usedStockCats.has(cat)) { usedStockCats.add(cat); withStock.push({ ...ev, fallback: CATEGORY_IMAGES[cat] }) }
  }

  const candidates: (FeaturedCandidate & { fallback?: string })[] = [...withImages, ...withStock]
  const chosen: (FeaturedCandidate & { fallback?: string })[] = []
  const usedCats = new Set<string>()
  // First pass: one event per category, for variety.
  for (const ev of candidates) {
    if (chosen.length === FEATURED_COUNT) break
    if (!usedCats.has(firstCat(ev))) { usedCats.add(firstCat(ev)); chosen.push(ev) }
  }
  // Second pass: fill any empty slots (e.g. a new town with few events).
  for (const ev of candidates) {
    if (chosen.length === FEATURED_COUNT) break
    if (!chosen.some(c => c.id === ev.id)) chosen.push(ev)
  }

  // No real photos at all: rotate stock photos by town so towns don't all look the same.
  const hasRealImages = chosen.some(ownPhoto)
  const seed = townSlug.length % CAT_PRIORITY.length
  const rotated = [...CAT_PRIORITY.slice(seed), ...CAT_PRIORITY.slice(0, seed)]
  const allCats = Object.keys(CATEGORY_IMAGES)

  return chosen.map((ev, i) => {
    let image = ownPhoto(ev) ? ev.image_url! : ev.fallback
    if (!image) {
      const unused = allCats.find(c => !usedStockCats.has(c)) || allCats[0]
      usedStockCats.add(unused)
      image = CATEGORY_IMAGES[unused]
    }
    if (!hasRealImages) image = CATEGORY_IMAGES[rotated[i % rotated.length]] || CATEGORY_IMAGES.community
    const { fallback: _unused, ...rest } = ev
    void _unused
    return { ...rest, image }
  })
}
