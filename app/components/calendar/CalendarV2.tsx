'use client'

// app/components/calendar/CalendarV2.tsx
// The "town bulletin" calendar (redesign, Dec 2026), used by /[town],
// /[town]/today and /[town]/this-weekend.
//
// Data comes from the server (app/lib/calendarData.ts via app/[town]/calendarPage.tsx),
// so the first HTML already has the events. The first render uses the server's
// clock (renderedAt) so it matches the server HTML exactly; right after it
// loads, the browser switches to its own clock and drops anything that has
// ended since the cached page was made.
// Every analytics event from here carries design: 'v2' (kept so PostHog
// history stays comparable with the old design).

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { todayPT, addDays, dayOfWeek } from '../../lib/dates'
import { track, type AnalyticsEvent } from '../../lib/analytics'
import { EVENT_CATEGORIES, LIVE_MUSIC } from '../../lib/tokens'
import SiteHeader from '../site/SiteHeader'
import EventRow from './EventRow'
import PickDates from './PickDates'
import TownMenu from './TownMenu'
import TownArt, { hasTownArt } from './TownArt'
import type { Town } from '../../lib/calendarData'
import { type CalEvent, dayHeading, daysAhead, hasEnded, hasMusic, isFree, isForKids, listOf, normalizeCat, rangeLabel } from './display'
import s from './calendar.module.css'

export type View = 'all' | 'today' | 'weekend' | 'pick'
type AiFilters = { cats?: string[]; tags?: string[]; dateFrom?: string | null; dateTo?: string | null; keyword?: string }
type Saved = { town: string; view: View; from: string | null; to: string | null; what: string[]; free: boolean; noKids?: boolean; search: string; ai: AiFilters | null; back: boolean }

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
const load = (): Saved | null => { try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null') } catch { return null } }
const save = (v: Saved) => { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(v)) } catch { /* private mode */ } }

type SpeechCtor = new () => { lang: string; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onend: () => void; onerror: () => void; start: () => void }
function speechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

/** URL for each date view, so Today / This weekend can be shared and found by search. */
const viewPath = (town: string, v: View) =>
  v === 'today' ? `/${town}/today` : v === 'weekend' ? `/${town}/this-weekend` : `/${town}`

type Props = {
  townSlug: string
  townName: string
  isCounty: boolean          // county-wide page (e.g. Marin): shows each event's town
  events: CalEvent[]
  towns: Town[]              // active towns, for "Change town"
  renderedAt: number         // server time (ms) the page was made
  initialView?: View
}

export default function CalendarV2({ townSlug, townName, isCounty, events, towns, renderedAt, initialView = 'all' }: Props) {
  const router = useRouter()
  const isMarin = isCounty

  const [now, setNow] = useState(() => new Date(renderedAt))
  const [ready, setReady] = useState(false)           // URL params / saved filters applied
  const [view, setView] = useState<View>(initialView)
  const [from, setFrom] = useState<string | null>(null)
  const [to, setTo] = useState<string | null>(null)
  const [what, setWhat] = useState<string[]>([])      // category keys and/or 'music'
  const [free, setFree] = useState(false)
  const [noKids, setNoKids] = useState(false)       // "Hide kids & teens"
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

  const today = todayPT(now)
  const [sat, sun] = weekend(today)

  const t = useCallback((name: AnalyticsEvent, props: Record<string, unknown> = {}) =>
    track(name, { ...props, town: townSlug, design: 'v2' }), [townSlug])

  // ── Startup: sign-in links, homepage search params, or saved filters ──
  useEffect(() => {
    setNow(new Date())   // switch from the server's clock to the visitor's
    if (window.location.hash?.includes('access_token')) { router.push('/auth/confirm' + window.location.hash); return }
    // Read the query string directly: useSearchParams() would stop Next from
    // putting the calendar in the server HTML.
    const query = new URLSearchParams(window.location.search)
    const p = (k: string) => query.get(k)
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
        setFree(saved.free); setNoKids(!!saved.noKids); setSearch(saved.search); setAi(saved.ai)
      }
    }
    setHasSpeech(!!speechCtor() && !/^((?!chrome|android).)*safari/i.test(navigator.userAgent))
    setReady(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (ready) save({ town: townSlug, view, from, to, what, free, noKids, search, ai, back: false })
  }, [ready, townSlug, view, from, to, what, free, noKids, search, ai])

  // Keep the address in step with the date view (no reload), e.g. Today → /mill-valley/today.
  useEffect(() => {
    if (!ready) return
    const path = viewPath(townSlug, view)
    if (window.location.pathname !== path) window.history.replaceState(null, '', path)
  }, [ready, townSlug, view])

  // New filters: start from the top of the list again.
  useEffect(() => { setLimit(PAGE_SIZE); setOpenId(null) }, [view, from, to, what, free, noKids, ai])


  // ── Filtering ──
  // A cached page can be a few minutes old, so also drop anything before today.
  const upcoming = useMemo(
    () => events.filter(ev => ev.date >= today && !hasEnded(ev, today, now)),
    [events, today, now])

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
    if (noKids && isForKids(ev)) return false
    const hay = `${ev.title} ${ev.description || ''} ${ev.location || ''} ${ev.organization || ''}`.toLowerCase()
    if (ai?.keyword) {
      const kw = ai.keyword.toLowerCase()
      const musical = MUSIC_TERMS.some(term => kw.includes(term) || term.includes(kw))
      if (!(musical ? MUSIC_TERMS : [kw]).some(term => hay.includes(term))) return false
    } else if (!ai && search.trim() && !hay.includes(search.trim().toLowerCase())) {
      return false
    }
    return true
  }), [upcoming, view, today, sat, sun, from, to, what, free, noKids, ai, search])

  // Show about PAGE_SIZE events, finishing the last day so a day is never cut in half.
  // Today and This weekend show everything, so those pages list every event.
  const cap = view === 'today' || view === 'weekend' ? Infinity : limit
  const shown: CalEvent[] = []
  for (const ev of filtered) {
    if (shown.length >= cap && ev.date !== shown[shown.length - 1].date) break
    shown.push(ev)
  }
  const days: { date: string; events: CalEvent[] }[] = []
  for (const ev of shown) {
    const last = days[days.length - 1]
    if (last && last.date === ev.date) last.events.push(ev)
    else days.push({ date: ev.date, events: [ev] })
  }

  const activeFilters = what.length + (free ? 1 : 0) + (noKids ? 1 : 0)
  const searchActive = !!(ai || search.trim())
  const noResults = ready && filtered.length === 0 && !(view === 'pick' && !from)

  useEffect(() => {
    if (noResults) t('no_results', { view, filters: activeFilters, searched: searchActive })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noResults, view, what, free, noKids, ai, from, to])

  // ── Actions ──
  function applyAi(f: AiFilters) {
    setAi(f)
    const sel = new Set<string>((f.cats || []).map(normalizeCat).filter(k => EVENT_CATEGORIES.some(c => c.key === k)))
    if ((f.tags || []).includes('music')) sel.add('music')
    setWhat(Array.from(sel))
    setFree((f.tags || []).includes('free'))
    // Asking for kids' things ("free things for kids") turns the hide switch off.
    if (sel.has('family') || (f.tags || []).includes('family')) setNoKids(false)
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
    setSearch(''); setAi(null); setWhat([]); setFree(false); setNoKids(false); setView('all'); setFrom(null); setTo(null)
  }

  function clearFilters() {
    t('filters_cleared')
    setWhat([]); setFree(false); setNoKids(false)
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
    // Choosing Family while kids' events are hidden would show nothing.
    if (on && key === 'family') setNoKids(false)
  }

  function toggleNoKids() {
    const on = !noKids
    t('tag_filter', { tag: 'no_kids', on })
    setNoKids(on)
    if (on) setWhat(prev => prev.filter(k => k !== 'family'))
  }

  function toggleFree() {
    t('tag_filter', { tag: 'free', on: !free })
    setFree(f => !f)
  }

  const closeTownMenu = useCallback(() => setTownPanel(false), [])

  function goToTown(slug: string) {
    t('town_changed', { from: townSlug, to: slug, source: 'calendar' })
    setTownPanel(false)
    router.push(`/${slug}`)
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
      save({ town: townSlug, view, from, to, what, free, noKids, search, ai, back: true })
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
  const n = filtered.filter(ev => !ev.cancelled_at).length   // cancelled ones are listed, not counted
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
  // County of this page's town (for the masthead drawing); a county page is its own county.
  const townCounty = isCounty ? townSlug : towns.find(tw => tw.slug === townSlug)?.county ?? null
  // Nearby places shown with this town ("Includes Tam Valley, … and Muir Beach").
  const townIncludes = isCounty ? [] : towns.find(tw => tw.slug === townSlug)?.includes ?? []

  return (
    <div className={s.page}>
      <SiteHeader townSlug={townSlug} townName={townName} active="events" onPostEvent={() => t('post_event_clicked')} />

      <main className={s.wrap}>
        <section className={`${s.masthead} ${hasTownArt(townSlug, townCounty) ? s.mastheadArt : ''}`}>
          <div className={s.townRow}>
            <TownArt townSlug={townSlug} county={townCounty} />
            <div className={s.townHead}>
            <h1 className={s.townName}>{townName}</h1>
            <div className={s.townMenuWrap}>
              <button className={s.changeTown} data-town-button aria-expanded={townPanel} aria-haspopup="dialog" onClick={() => setTownPanel(o => !o)}>
                Change town
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              {townPanel && <TownMenu towns={towns} current={townSlug} onPick={goToTown} onClose={closeTownMenu} />}
            </div>
            </div>
          </div>
          {townIncludes.length > 0 && <p className={s.includes}>Includes {listOf(townIncludes)}</p>}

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
            {noKids && <button className={s.chip} onClick={toggleNoKids} aria-label="Show kids and teen events again">No kids &amp; teens<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></button>}
            {free && <button className={s.chip} onClick={toggleFree} aria-label="Remove Free filter">Free<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></button>}
          </div>

          <div className={s.countRow} aria-live="polite">
            <div>
              {searchActive
                ? <><strong>{nEvents}</strong> {ai?.keyword || search ? <>for “{ai?.keyword || search}”</> : 'match your search'}</>
                : <><strong>{nThings}</strong> {scope}</>}
            </div>
            {searchActive && <button className={s.linkBtn} onClick={clearSearch}>Clear search</button>}
            {!searchActive && activeFilters > 0 && <button className={s.linkBtn} onClick={clearFilters}>Clear filters</button>}
            {/* A setting for the list, not a kind of event: lives on the count line
                (computers). Phones: Filters panel → Who it's for. */}
            <button role="switch" aria-checked={noKids} className={`${s.kidsSwitch} ${s.desktopOnly}`} onClick={toggleNoKids}>
              Hide kids &amp; teens<span className={`${s.track} ${noKids ? s.trackOn : ''}`} aria-hidden="true" />
            </button>
          </div>
        </section>

        <section className={s.list} aria-label="Events">
          {days.map(d => (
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

          {shown.length < filtered.length && (
            <button className={s.showMore} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              Show more ({filtered.length - shown.length} more)
            </button>
          )}

          {!noResults && (
            <div className={s.endNote}>
              <strong className={s.endTitle}>Know something we’re missing?</strong>
              Concerts, club meetings, story times — if it’s happening in {townName}, it belongs here.{' '}
              <Link href="/post-event" className={s.endLink} onClick={() => t('post_event_clicked', { source: 'end_of_list' })}>Add an event →</Link>
            </div>
          )}

          {noResults && (
            <div className={s.empty}>
              No events match {searchActive ? 'your search' : 'these choices'} in {townName}.{' '}
              {(activeFilters > 0 || searchActive || view !== 'all') && (
                <button className={s.linkBtn} onClick={clearSearch}>Show all events</button>
              )}
              {!isMarin && <> or <Link href="/marin" style={{ fontWeight: 700 }}>look across all of Marin</Link>.</>}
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
              <div className={s.smallLabel} style={{ margin: '20px 0 8px' }}>Who it’s for</div>
              <div className={s.optGrid}>
                <button className={optClass(noKids)} aria-pressed={noKids} onClick={toggleNoKids}>Hide kids &amp; teens</button>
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
