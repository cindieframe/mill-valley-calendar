'use client'

// app/components/calendar/CalendarV2.tsx
// The "town bulletin" calendar (redesign, Dec 2026). Shown at
// /[town]/preview while it's compared with the current calendar
// (app/[town]/page.tsx). To switch over, render <CalendarV2 routeSuffix="" />
// from app/[town]/page.tsx and delete the old page code.
//
// Data: getEvents() (app/events.ts) — approved events from today on.
// Every analytics event from here carries design: 'v2' so the two designs
// can be compared in PostHog.

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { getEvents } from '../../events'
import { supabase } from '../../supabase'
import { todayPT, addDays, dayOfWeek } from '../../lib/dates'
import { track, type AnalyticsEvent } from '../../lib/analytics'
import { bulletinCssVars, EVENT_CATEGORIES, LIVE_MUSIC } from '../../lib/tokens'
import { serif, sans } from '../../lib/fonts'
import BulletinHeader from './BulletinHeader'
import EventRow from './EventRow'
import PickDates from './PickDates'
import TownMenu from './TownMenu'
import TownArt from './TownArt'
import { type CalEvent, dayHeading, daysAhead, hasEnded, hasMusic, isFree, normalizeCat, rangeLabel } from './display'
import s from './calendar.module.css'

type View = 'all' | 'today' | 'weekend' | 'pick'
type AiFilters = { cats?: string[]; tags?: string[]; dateFrom?: string | null; dateTo?: string | null; keyword?: string }
type Town = { slug: string; name: string; county?: string | null }
type Saved = { town: string; view: View; from: string | null; to: string | null; what: string[]; free: boolean; search: string; ai: AiFilters | null; back: boolean }

const PAGE_SIZE = 40
const STORE_KEY = 'townstir_v2_filters'
// A music search should find concerts, jazz nights etc. even when the
// keyword itself isn't in the title.
const MUSIC_TERMS = ['music', 'musical', 'concert', 'band', 'jazz', 'folk', 'rock', 'acoustic', 'singer', 'song', 'perform', 'ensemble', 'orchestra', 'symphony', 'choir', 'violin', 'guitar', 'flute', 'rhythm', 'melody', 'tune', 'gong', 'drum']

function weekend(today: string): [string, string] {
  const day = dayOfWeek(today)
  const sat = addDays(today, day === 0 ? -1 : (6 - day + 7) % 7)
  return [sat, addDays(sat, 1)]
}
const titleCase = (slug: string) => slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
const load = (): Saved | null => { try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null') } catch { return null } }
const save = (v: Saved) => { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(v)) } catch { /* private mode */ } }

type SpeechCtor = new () => { lang: string; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onend: () => void; onerror: () => void; start: () => void }
function speechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

export default function CalendarV2({ routeSuffix = '/preview' }: { routeSuffix?: string }) {
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const townSlug = ((params?.town as string) || 'mill-valley').toLowerCase()
  const isMarin = townSlug === 'marin'

  const [events, setEvents] = useState<CalEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [towns, setTowns] = useState<Town[]>([])
  const [ready, setReady] = useState(false)           // URL params / saved filters applied
  const [view, setView] = useState<View>('all')
  const [from, setFrom] = useState<string | null>(null)
  const [to, setTo] = useState<string | null>(null)
  const [what, setWhat] = useState<string[]>([])      // category keys and/or 'music'
  const [free, setFree] = useState(false)
  const [search, setSearch] = useState('')
  const [ai, setAi] = useState<AiFilters | null>(null)
  const [searching, setSearching] = useState(false)
  const [listening, setListening] = useState(false)
  const [hasSpeech, setHasSpeech] = useState(false)
  const [openId, setOpenId] = useState<string | number | null>(null)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [townPanel, setTownPanel] = useState(false)
  const [pickOpen, setPickOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)

  const today = todayPT()
  const [sat, sun] = weekend(today)

  const t = useCallback((name: AnalyticsEvent, props: Record<string, unknown> = {}) =>
    track(name, { ...props, town: townSlug, design: 'v2' }), [townSlug])

  // ── Startup: sign-in links, homepage search params, or saved filters ──
  useEffect(() => {
    if (window.location.hash?.includes('access_token')) { router.push('/auth/confirm' + window.location.hash); return }
    const p = (k: string) => searchParams.get(k)
    if (p('search') || p('cats') || p('tags') || p('dateFrom') || p('keyword')) {
      if (p('search')) setSearch(p('search') || '')
      applyAi({
        cats: (p('cats') || '').split(',').filter(Boolean),
        tags: (p('tags') || '').split(',').filter(Boolean),
        dateFrom: p('dateFrom'), dateTo: p('dateTo'), keyword: p('keyword') || '',
      })
    } else {
      const saved = load()
      if (saved && saved.back && saved.town === townSlug) {
        setView(saved.view); setFrom(saved.from); setTo(saved.to); setWhat(saved.what)
        setFree(saved.free); setSearch(saved.search); setAi(saved.ai)
      }
    }
    setHasSpeech(!!speechCtor() && !/^((?!chrome|android).)*safari/i.test(navigator.userAgent))
    setReady(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (ready) save({ town: townSlug, view, from, to, what, free, search, ai, back: false })
  }, [ready, townSlug, view, from, to, what, free, search, ai])

  useEffect(() => {
    getEvents(townSlug).then(data => { setEvents(data as CalEvent[]); setLoading(false) })
    supabase.from('towns').select('slug, name, county').eq('active', true).order('name')
      .then(({ data }) => setTowns((data || []) as Town[]))
  }, [townSlug])

  // New filters: start from the top of the list again.
  useEffect(() => { setLimit(PAGE_SIZE); setOpenId(null) }, [view, from, to, what, free, ai])

  const townName = isMarin ? 'Marin County' : (towns.find(x => x.slug === townSlug)?.name || titleCase(townSlug))

  // ── Filtering ──
  const upcoming = useMemo(() => {
    const now = new Date()
    return events.filter(ev => !hasEnded(ev, today, now))
  }, [events, today])

  const eventDates = useMemo(() => new Set(upcoming.map(ev => ev.date)), [upcoming])
  const browseCats = EVENT_CATEGORIES.filter(c => c.browse && upcoming.some(ev => ev.cats.some(k => normalizeCat(k) === c.key)))
  const musicAvailable = upcoming.some(hasMusic)
  const whatOptions = [...browseCats.map(c => ({ key: c.key, label: c.label, color: c.color })),
    ...(musicAvailable ? [{ key: LIVE_MUSIC.key, label: LIVE_MUSIC.label, color: LIVE_MUSIC.color }] : [])]

  const filtered = useMemo(() => upcoming.filter(ev => {
    if (view === 'today' && ev.date !== today) return false
    if (view === 'weekend' && ev.date !== sat && ev.date !== sun) return false
    if (view === 'pick') {
      if (!from) return false
      if (ev.date < from || ev.date > (to || from)) return false
    }
    if (what.length > 0 && !what.some(k => (k === 'music' ? hasMusic(ev) : ev.cats.some(c => normalizeCat(c) === k)))) return false
    if (free && !isFree(ev)) return false
    const hay = `${ev.title} ${ev.description || ''} ${ev.location || ''} ${ev.organization || ''}`.toLowerCase()
    if (ai?.keyword) {
      const kw = ai.keyword.toLowerCase()
      const musical = MUSIC_TERMS.some(term => kw.includes(term) || term.includes(kw))
      if (!(musical ? MUSIC_TERMS : [kw]).some(term => hay.includes(term))) return false
    } else if (!ai && search.trim() && !hay.includes(search.trim().toLowerCase())) {
      return false
    }
    return true
  }), [upcoming, view, today, sat, sun, from, to, what, free, ai, search])

  // Show about PAGE_SIZE events, finishing the last day so a day is never cut in half.
  const shown: CalEvent[] = []
  for (const ev of filtered) {
    if (shown.length >= limit && ev.date !== shown[shown.length - 1].date) break
    shown.push(ev)
  }
  const days: { date: string; events: CalEvent[] }[] = []
  for (const ev of shown) {
    const last = days[days.length - 1]
    if (last && last.date === ev.date) last.events.push(ev)
    else days.push({ date: ev.date, events: [ev] })
  }

  const activeFilters = what.length + (free ? 1 : 0)
  const searchActive = !!(ai || search.trim())
  const noResults = !loading && ready && filtered.length === 0 && !(view === 'pick' && !from)

  useEffect(() => {
    if (noResults) t('no_results', { view, filters: activeFilters, searched: searchActive })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noResults, view, what, free, ai, from, to])

  // ── Actions ──
  function applyAi(f: AiFilters) {
    setAi(f)
    const sel = new Set<string>((f.cats || []).map(normalizeCat).filter(k => EVENT_CATEGORIES.some(c => c.key === k)))
    if ((f.tags || []).includes('music')) sel.add('music')
    setWhat(Array.from(sel))
    setFree((f.tags || []).includes('free'))
    if (f.dateFrom) {
      const end = f.dateTo || f.dateFrom
      if (f.dateFrom === today && end === today) setView('today')
      else if (f.dateFrom === sat && end === sun) setView('weekend')
      else { setView('pick'); setFrom(f.dateFrom); setTo(end === f.dateFrom ? null : end) }
    } else {
      setView('all')
    }
  }

  async function runSearch(text?: string, voice = false) {
    const query = (text ?? search).trim()
    if (!query) { setAi(null); return }
    setSearching(true)
    try {
      const res = await fetch('/api/conversational-search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
      })
      const f = (await res.json()) as AiFilters
      t('search', { query: query.slice(0, 100), source: 'calendar', voice })
      applyAi(f)
    } catch (e) {
      console.error(e)
    }
    setSearching(false)
  }

  function startVoice() {
    const Ctor = speechCtor()
    if (!Ctor) return
    const r = new Ctor()
    r.lang = 'en-US'
    r.onresult = e => { const said = e.results[0][0].transcript; setSearch(said); runSearch(said, true) }
    r.onend = () => setListening(false)
    r.onerror = () => setListening(false)
    setListening(true)
    r.start()
  }

  function clearSearch() {
    t('search_cleared')
    setSearch(''); setAi(null); setWhat([]); setFree(false); setView('all'); setFrom(null); setTo(null)
  }

  function clearFilters() {
    t('filters_cleared')
    setWhat([]); setFree(false)
  }

  function chooseView(v: View) {
    if (v === 'pick') { setPickOpen(o => !o); return }
    t('date_filter', { value: v })
    setView(v); setFrom(null); setTo(null); setPickOpen(false)
  }

  const applyDates = (f: string, end: string | null) => {
    t('date_filter', { value: 'pick' })
    t('dates_picked', { days: end ? Math.round((Date.parse(end) - Date.parse(f)) / 86400000) + 1 : 1 })
    setView('pick'); setFrom(f); setTo(end); setPickOpen(false)
  }
  const closePick = useCallback(() => setPickOpen(false), [])

  function toggleWhat(key: string) {
    const on = !what.includes(key)
    if (key === 'music') t('tag_filter', { tag: 'music', on })
    else t('category_filter', { category: key, on })
    setWhat(prev => (on ? [...prev, key] : prev.filter(k => k !== key)))
  }

  function toggleFree() {
    t('tag_filter', { tag: 'free', on: !free })
    setFree(f => !f)
  }

  const closeTownMenu = useCallback(() => setTownPanel(false), [])

  function goToTown(slug: string) {
    t('town_changed', { from: townSlug, to: slug, source: 'calendar' })
    setTownPanel(false)
    router.push(`/${slug}${routeSuffix}`)
  }

  function toggleEvent(ev: CalEvent) {
    const opening = openId !== ev.id
    if (opening) t('event_expanded', { event_id: ev.id, position: filtered.indexOf(ev) + 1, days_ahead: daysAhead(ev.date, today) })
    setOpenId(opening ? ev.id : null)
  }

  function eventAction(ev: CalEvent, action: string) {
    t('event_action', { action, event_id: ev.id })
    if (action === 'open_full_page') {
      t('event_clicked', { event_id: ev.id, position: filtered.indexOf(ev) + 1, days_ahead: daysAhead(ev.date, today), source: 'calendar', view })
      save({ town: townSlug, view, from, to, what, free, search, ai, back: true })
    }
  }

  // Shorter search example on phones so the placeholder isn't cut off.
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)')
    const update = () => setNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  const searchPlaceholder = narrow ? 'Search “live music”' : 'Search, or ask: “free things for kids this weekend”'

  // ── Text ──
  const n = filtered.length
  const nEvents = `${n} ${n === 1 ? 'event' : 'events'}`
  const nThings = `${n} ${n === 1 ? 'thing' : 'things'} to do`
  const scope = view === 'today' ? 'today' : view === 'weekend' ? 'this weekend'
    : view === 'pick' && from ? `on ${rangeLabel(from, to)}` : 'in the next few weeks'
  const whatLabel = (k: string) => (k === 'music' ? LIVE_MUSIC.label : EVENT_CATEGORIES.find(c => c.key === k)?.label || k)

  const tabs: { v: View; long: React.ReactNode; short: string }[] = [
    { v: 'all', long: 'All dates', short: 'All' },
    { v: 'today', long: <>Today <small>{rangeLabel(today, null)}</small></>, short: 'Today' },
    { v: 'weekend', long: <>This weekend <small>{rangeLabel(sat, sun)}</small></>, short: 'Weekend' },
    { v: 'pick', long: view === 'pick' && from ? rangeLabel(from, to) : 'Pick dates', short: view === 'pick' && from ? rangeLabel(from, to) : 'Pick dates' },
  ]

  const pillClass = (on: boolean) => `${s.pill} ${on ? s.pillOn : ''}`
  const optClass = (on: boolean) => `${s.opt} ${on ? s.optOn : ''}`

  return (
    <div className={`${s.page} ${serif.variable} ${sans.variable}`} style={bulletinCssVars() as React.CSSProperties}>
      <BulletinHeader townSlug={townSlug} townName={townName} eventsHref={`/${townSlug}${routeSuffix}`}
        onPostEvent={() => t('post_event_clicked')} />

      <main className={s.wrap}>
        <section className={s.masthead}>
          <TownArt townSlug={townSlug} />
          <div className={s.townRow}>
            <h1 className={s.townName}>{townName}</h1>
            <div className={s.townMenuWrap}>
              <button className={s.changeTown} data-town-button aria-expanded={townPanel} aria-haspopup="dialog" onClick={() => setTownPanel(o => !o)}>
                Change town
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              {townPanel && <TownMenu towns={towns} current={townSlug} onPick={goToTown} onClose={closeTownMenu} />}
            </div>
          </div>

          <form className={s.search} role="search" onSubmit={e => { e.preventDefault(); runSearch() }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#5E5A50" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <label htmlFor="cal-search" className={s.srOnly}>Search events</label>
            <input id="cal-search" value={search} onChange={e => { setSearch(e.target.value); if (ai) setAi(null) }}
              placeholder={searchPlaceholder} autoComplete="off" />
            {searchActive && <button type="button" className={s.iconBtn} onClick={clearSearch} aria-label="Clear search">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>}
            {hasSpeech && <button type="button" className={`${s.iconBtn} ${listening ? s.listening : ''}`} onClick={startVoice} aria-label="Search by voice">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
            </button>}
            <button type="submit" className={s.searchBtn} disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
          </form>

          <div className={s.filters}>
            <div className={s.smallLabel}>When</div>
            <div className={s.tabs}>
              {tabs.map(tab => (
                <button key={tab.v} className={`${s.tab} ${view === tab.v ? s.tabOn : ''}`} aria-pressed={view === tab.v}
                  onClick={() => chooseView(tab.v)} {...(tab.v === 'pick' ? { 'data-pick-dates': true, 'aria-expanded': pickOpen } : {})}>
                  {tab.v === 'pick' && <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>}
                  <span className={s.longLabel}>{tab.long}</span><span className={s.shortLabel}>{tab.short}</span>
                </button>
              ))}
              {pickOpen && <PickDates today={today} from={from} to={to} eventDates={eventDates} onApply={applyDates} onCancel={closePick} />}
            </div>

            <div className={`${s.smallLabel} ${s.desktopOnly}`}>What</div>
            <div className={`${s.pills} ${s.desktopOnly}`}>
              <button className={pillClass(what.length === 0)} aria-pressed={what.length === 0}
                onClick={() => { if (what.length) { t('category_filter_cleared'); setWhat([]) } }}>All</button>
              {whatOptions.map(o => (
                <button key={o.key} className={pillClass(what.includes(o.key))} aria-pressed={what.includes(o.key)} onClick={() => toggleWhat(o.key)}>
                  <span className={s.dot} style={{ background: o.color }} aria-hidden="true" />{o.label}
                </button>
              ))}
              <span className={s.vdivider} aria-hidden="true" />
              <button className={`${pillClass(free)} ${s.freePill}`} aria-pressed={free} onClick={toggleFree}>Free</button>
            </div>
          </div>

          <div className={s.phoneFilters}>
            <button className={s.btn} style={{ fontWeight: 700 }} onClick={() => { setSheetOpen(true); t('filter_drawer_opened') }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
              {activeFilters ? `Filters · ${activeFilters}` : 'Filters'}
            </button>
            {what.map(k => (
              <button key={k} className={s.chip} onClick={() => toggleWhat(k)} aria-label={`Remove ${whatLabel(k)} filter`}>
                {whatLabel(k)}<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
              </button>
            ))}
            {free && <button className={s.chip} onClick={toggleFree} aria-label="Remove Free filter">Free<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></button>}
          </div>

          <div className={s.countRow} aria-live="polite">
            <div>
              {loading ? 'Loading events…' : searchActive
                ? <><strong>{nEvents}</strong> {ai?.keyword || search ? <>for “{ai?.keyword || search}”</> : 'match your search'}</>
                : <><strong>{nThings}</strong> {scope}</>}
            </div>
            {searchActive && <button className={s.linkBtn} onClick={clearSearch}>Clear search</button>}
            {!searchActive && activeFilters > 0 && <button className={s.linkBtn} onClick={clearFilters}>Clear filters</button>}
          </div>
        </section>

        <section className={s.list} aria-label="Events">
          {loading && <div className={s.loading}>Loading events…</div>}

          {!loading && days.map(d => (
            <div key={d.date}>
              <h2 className={s.day}>{dayHeading(d.date, today)}</h2>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {d.events.map(ev => (
                  <EventRow key={ev.id} ev={ev} isOpen={openId === ev.id} showTown={isMarin}
                    onToggle={() => toggleEvent(ev)} onAction={a => eventAction(ev, a)} />
                ))}
              </ul>
            </div>
          ))}

          {!loading && shown.length < filtered.length && (
            <button className={s.showMore} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              Show more ({filtered.length - shown.length} more)
            </button>
          )}

          {!loading && !noResults && (
            <div className={s.endNote}>
              <strong className={s.endTitle}>Know something we’re missing?</strong>
              Concerts, club meetings, story times — if it’s happening in {townName}, it belongs here.{' '}
              <Link href="/post-event" className={s.endLink} onClick={() => t('post_event_clicked', { source: 'end_of_list' })}>Add an event →</Link>
              <div className={s.endVolunteer}>
                Want to help out? <Link href="/volunteering" className={s.endLink}>See volunteer opportunities →</Link>
              </div>
            </div>
          )}

          {noResults && (
            <div className={s.empty}>
              No events match {searchActive ? 'your search' : 'these choices'} in {townName}.{' '}
              {(activeFilters > 0 || searchActive || view !== 'all') && (
                <button className={s.linkBtn} onClick={clearSearch}>Show all events</button>
              )}
              {!isMarin && <> or <Link href={`/marin${routeSuffix}`} style={{ fontWeight: 700 }}>look across all of Marin</Link>.</>}
              <div style={{ marginTop: 12 }}>
                Or lend a hand: <Link href="/volunteering" style={{ fontWeight: 700 }}>see volunteer opportunities →</Link>
              </div>
            </div>
          )}
        </section>
      </main>

      {sheetOpen && (
        <>
          <div className={s.scrim} onClick={() => setSheetOpen(false)} aria-hidden="true" />
          <div className={s.sheet} role="dialog" aria-modal="true" aria-label="Filters">
            <div className={s.sheetHead}>
              <h2 className={s.sheetTitle}>Filters</h2>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className={s.linkBtn} onClick={clearFilters} style={{ padding: '0 10px', minHeight: 44 }}>Clear all</button>
                <button className={s.iconBtn} style={{ width: 44, height: 44, color: 'var(--ink)' }} onClick={() => setSheetOpen(false)} aria-label="Close filters">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </div>
            </div>
            <div className={s.sheetBody}>
              <div className={s.smallLabel} style={{ margin: '14px 0 8px' }}>Type of event</div>
              <div className={s.optGrid}>
                {whatOptions.map(o => (
                  <button key={o.key} className={optClass(what.includes(o.key))} aria-pressed={what.includes(o.key)} onClick={() => toggleWhat(o.key)}>
                    <span className={s.dot} style={{ background: o.color }} aria-hidden="true" />{o.label}
                  </button>
                ))}
              </div>
              <div className={s.smallLabel} style={{ margin: '20px 0 8px' }}>Price</div>
              <div className={s.optGrid}>
                <button className={optClass(free)} aria-pressed={free} onClick={toggleFree} style={{ color: 'var(--green)' }}>Free</button>
              </div>
            </div>
            <div className={s.sheetFoot}>
              <button className={`${s.btn} ${s.btnDark}`} onClick={() => setSheetOpen(false)}>
                {n === 0 ? 'No events — change filters' : `Show ${nEvents}`}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
