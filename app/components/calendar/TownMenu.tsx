'use client'

// "Change town" menu: a floating list, not a grid, so it scales as Townstir adds towns.
// - Up to SEARCH_AT towns: one alphabetical list, the county-wide option first.
// - More than that: a "Type a town" box appears and towns are grouped by county.
// Each town shows the nearby places it includes in small type, and the search
// finds a town by them ("Muir Beach" → Mill Valley).
// Closes on Escape, outside click, or picking a town.

import { useEffect, useMemo, useRef, useState } from 'react'
import s from './calendar.module.css'

export type MenuTown = { slug: string; name: string; county?: string | null; includes?: string[] }   // includes: nearby places (Muir Beach → Mill Valley)

const SEARCH_AT = 12

// County-wide pages that exist today. Add an entry when another county gets one.
const COUNTY_PAGES: Record<string, { slug: string; label: string }> = {
  Marin: { slug: 'marin', label: 'All of Marin County' },
}

export default function TownMenu({ towns, current, onPick, onClose }: {
  towns: MenuTown[]
  current: string
  onPick: (slug: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState('')
  const big = towns.length > SEARCH_AT

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (ref.current && !ref.current.contains(el) && !el.closest('[data-town-button]')) onClose()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    if (big) inputRef.current?.focus()
    else ref.current?.querySelector<HTMLElement>('[aria-current="page"], button')?.focus()
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [big, onClose])

  // Group by county (alphabetical), towns alphabetical within each.
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const shown = towns.filter(t => !needle || t.name.toLowerCase().includes(needle) ||
      (t.includes || []).some(p => p.toLowerCase().includes(needle)))
    const byCounty = new Map<string, MenuTown[]>()
    for (const t of shown) {
      const c = (t.county || '').replace(/\s*county\s*$/i, '').trim() || 'Other'
      if (!byCounty.has(c)) byCounty.set(c, [])
      byCounty.get(c)!.push(t)
    }
    return [...byCounty.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([county, list]) => ({ county, list: list.sort((a, b) => a.name.localeCompare(b.name)) }))
  }, [towns, q])

  const item = (slug: string, label: string, includes: string[] = []) => {
    const on = slug === current
    return (
      <li key={slug}>
        <button type="button" className={`${s.townItem} ${on ? s.townItemOn : ''}`}
          aria-current={on ? 'page' : undefined} onClick={() => onPick(slug)}>
          <span>
            {label}
            {includes.length > 0 && <span className={s.townSub}>{includes.join(', ')}</span>}
          </span>
          {on && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>}
        </button>
      </li>
    )
  }

  // Small list: one alphabetical list with every county-wide page first.
  if (!big) {
    const all = [...towns].sort((a, b) => a.name.localeCompare(b.name))
    return (
      <div ref={ref} className={s.townMenu} role="dialog" aria-label="Choose a town">
        <div className={s.townScroll}>
          <ul className={s.townList}>
            {Object.values(COUNTY_PAGES).map(c => item(c.slug, c.label))}
            <li aria-hidden="true" className={s.townSep} />
            {all.map(t => item(t.slug, t.name, t.includes))}
          </ul>
        </div>
      </div>
    )
  }

  return (
    <div ref={ref} className={s.townMenu} role="dialog" aria-label="Choose a town">
      {big && (
        <div className={s.townSearch}>
          <label htmlFor="town-search" className={s.srOnly}>Type a town</label>
          <input id="town-search" ref={inputRef} value={q} onChange={e => setQ(e.target.value)}
            placeholder="Type a town" autoComplete="off" />
        </div>
      )}
      <div className={s.townScroll}>
        {groups.map(g => {
          const countyPage = COUNTY_PAGES[g.county]
          const showCounty = countyPage && !q.trim()
          return (
            <div key={g.county}>
              {big && <div className={s.townGroup}>{g.county} County</div>}
              <ul className={s.townList}>
                {showCounty && item(countyPage.slug, countyPage.label)}
                {showCounty && <li aria-hidden="true" className={s.townSep} />}
                {g.list.map(t => item(t.slug, t.name, t.includes))}
              </ul>
            </div>
          )
        })}
        {groups.length === 0 && <div className={s.townEmpty}>No town matches “{q}”.</div>}
      </div>
    </div>
  )
}
