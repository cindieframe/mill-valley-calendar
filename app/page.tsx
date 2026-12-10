// app/page.tsx — the homepage (townstir.com).
// Rendered on the server and cached (refreshed at most every 10 min), so the
// first view and search engines get the featured events right away.
// Interactive parts (search, change town) are in ./HomeClient.tsx.

import HomeClient from './HomeClient'
import { getActiveTowns, getFeaturedCandidates, getPlace } from './lib/calendarData'

export const revalidate = 600

const DEFAULT_TOWN = 'mill-valley'

export default async function HomePage() {
  const [place, towns] = await Promise.all([getPlace(DEFAULT_TOWN), getActiveTowns()])
  const candidates = place ? await getFeaturedCandidates(place) : []
  return (
    <HomeClient
      initialTown={{ slug: DEFAULT_TOWN, name: place?.name || 'Mill Valley' }}
      initialCandidates={candidates}
      towns={towns}
    />
  )
}
