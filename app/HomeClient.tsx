'use client'

// app/HomeClient.tsx
// The homepage's interactive parts: search, "Change town", and the featured
// events. The first town's events come from the server (app/page.tsx), so the
// page shows them immediately; changing town loads that town's from
// /api/featured.

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import SiteHeader from './components/site/SiteHeader'
import TownMenu, { type MenuTown } from './components/calendar/TownMenu'
import site from './components/site/site.module.css'
import cal from './components/calendar/calendar.module.css'
import { buildFeatured, HERO_IMAGE, type FeaturedCandidate } from './lib/featured'
import { tidyTitle } from './components/calendar/display'
import { track } from './lib/analytics'
import s from './home.module.css'

type Town = { slug: string; name: string }

const cardDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '')

/** Event photos that won't look right as a tall card: too small, too wide, or broken. */
function findBadImages(urls: string[]): Promise<Set<string>> {
  return Promise.all(urls.map(url => new Promise<string | null>(resolve => {
    const img = new window.Image()
    img.onload = () => resolve(img.naturalWidth < 400 || img.naturalHeight < 400 || img.naturalWidth > img.naturalHeight * 2 ? url : null)
    img.onerror = () => resolve(url)
    img.src = url
  }))).then(bad => new Set(bad.filter((u): u is string => !!u)))
}

export default function HomeClient({ initialTown, initialCandidates, towns }: {
  initialTown: Town
  initialCandidates: FeaturedCandidate[]
  towns: MenuTown[]
}) {
  const router = useRouter()
  const [town, setTown] = useState<Town>(initialTown)
  const [candidates, setCandidates] = useState(initialCandidates)
  const [badImages, setBadImages] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [searching, setSearching] = useState(false)

  const featured = buildFeatured(candidates, town.slug, badImages)

  // Shorter search example on phones so it isn't cut off. (The homepage box is
  // narrower than the calendar's, so its desktop example is shorter too.)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)')
    const update = () => setNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Check event photos in the browser (sizes aren't stored); swap any bad ones for stock photos.
  useEffect(() => {
    const urls = [...new Set(candidates.map(c => c.image_url).filter((u): u is string => !!u))]
    if (!urls.length) return
    let live = true
    findBadImages(urls).then(bad => { if (live && bad.size) setBadImages(bad) })
    return () => { live = false }
  }, [candidates])

  async function pickTown(slug: string) {
    setMenuOpen(false)
    if (slug === town.slug) return
    const name = slug === 'marin' ? 'Marin County' : towns.find(t => t.slug === slug)?.name || slug
    track('town_changed', { from: town.slug, to: slug, source: 'landing' })
    setTown({ slug, name })
    setLoading(true)
    try {
      const res = await fetch(`/api/featured?town=${encodeURIComponent(slug)}`)
      const json = await res.json()
      setBadImages(new Set())
      setCandidates(res.ok ? json.events : [])
    } catch {
      setCandidates([])
    }
    setLoading(false)
  }
  const closeMenu = useCallback(() => setMenuOpen(false), [])

  // Search: the same "ask in plain words" search as the calendar; results open in the calendar.
  async function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    const q = search.trim()
    if (!q) { router.push(`/${town.slug}`); return }
    setSearching(true)
    track('search', { query: q.slice(0, 100), source: 'landing', town: town.slug })
    try {
      const res = await fetch('/api/conversational-search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }),
      })
      const f = await res.json()
      const params = new URLSearchParams()
      if (f.cats?.length) params.set('cats', f.cats.join(','))
      if (f.tags?.length) params.set('tags', f.tags.join(','))
      if (f.dateFrom) params.set('dateFrom', f.dateFrom)
      if (f.dateTo) params.set('dateTo', f.dateTo)
      if (f.keyword) params.set('keyword', f.keyword)
      params.set('search', f.keyword || q)
      router.push(`/${town.slug}?${params.toString()}`)
    } catch {
      router.push(`/${town.slug}?search=${encodeURIComponent(q)}`)
    }
  }

  const browseAll = () => track('browse_all_clicked', { town: town.slug })

  return (
    <div className={site.page}>
      <SiteHeader townSlug={town.slug} townName={town.name} onPostEvent={() => track('post_event_clicked', { source: 'landing' })} />

      <section className={s.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={HERO_IMAGE} alt="" className={s.heroImg} fetchPriority="high" />
        <div className={s.heroShade} />
        <div className={s.heroInner}>
          <h1 className={s.heroTitle}>
            What’s happening in{' '}
            <span className={`${cal.townMenuWrap} ${s.heroMenuWrap}`}>
              <button className={s.heroTownPick} data-town-button aria-expanded={menuOpen} aria-haspopup="dialog"
                aria-label={`${town.slug === 'marin' ? 'Marin' : town.name} — change town`} onClick={() => setMenuOpen(o => !o)}>
                {town.slug === 'marin' ? 'Marin' : town.name}
                <svg width="0.55em" height="0.55em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M5 9l7 7 7-7" /></svg>
              </button>
              {menuOpen && <TownMenu towns={towns} current={town.slug} onPick={pickTown} onClose={closeMenu} />}
            </span>
          </h1>
          <form className={`${site.search} ${s.heroSearch}`} role="search" onSubmit={handleSearch}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#5E5A50" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <label htmlFor="home-search" className={site.srOnly}>Search events</label>
            <input id="home-search" value={search} onChange={e => setSearch(e.target.value)} placeholder={narrow ? 'Search “live music”' : 'Search, or ask: “free things for kids”'} autoComplete="off" />
            <button type="submit" className={site.searchBtn} disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
          </form>
        </div>
      </section>

      <div className={site.wrap}>
        <nav className={s.quick} aria-label={`${town.name} events`}>
          <Link className={site.btn} href={`/${town.slug}/today`} onClick={browseAll}>Today</Link>
          <Link className={site.btn} href={`/${town.slug}/this-weekend`} onClick={browseAll}>This weekend</Link>
          <Link className={`${site.btn} ${site.btnGreen}`} href={`/${town.slug}`} onClick={browseAll}>All {town.name} events →</Link>
        </nav>

        <section className={s.section}>
          <div className={s.sectionHead}>
            <h2 className={s.sectionTitle}>Coming up in {town.name}</h2>
          </div>

          {loading ? <p className={s.empty}>Loading…</p>
            : featured.length === 0 ? <p className={s.empty}>No upcoming events listed yet. <Link className={site.link} href="/post-event">Add one →</Link></p>
            : (
              <ul className={s.grid}>
                {featured.map((ev, i) => (
                  <li key={ev.id}>
                    <Link className={s.card} href={`/event/${ev.id}`}
                      onClick={() => track('event_clicked', { event_id: ev.id, position: i + 1, source: 'landing_featured', town: town.slug })}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img className={s.cardImg} src={ev.image} alt="" loading={i < 2 ? 'eager' : 'lazy'} />
                      <div className={s.cardWhen}>{cardDate(ev.date)}{ev.time ? ` · ${ev.time}` : ''}</div>
                      <div className={s.cardTitle}>{tidyTitle(ev.title)}</div>
                      {ev.organization && <div className={s.cardOrg}>{ev.organization}</div>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}

          <div className={s.more}>
            <Link className={`${site.btn} ${site.btnDark}`} href={`/${town.slug}`} onClick={browseAll}>See all {town.name} events →</Link>
          </div>
        </section>
      </div>
    </div>
  )
}
