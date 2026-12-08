'use client'

// app/components/calendar/PickDates.tsx
// Month calendar for "Pick dates": tap one day, or a first and last day.
// Dots mark days that have events. Dates are Pacific 'YYYY-MM-DD' strings.

import { useEffect, useRef, useState } from 'react'
import { addDays, dayOfWeek, noonDate } from '../../lib/dates'
import { rangeLabel } from './display'
import s from './calendar.module.css'

const monthStart = (date: string) => date.slice(0, 8) + '01'
function shiftMonth(first: string, by: number): string {
  const [y, m] = first.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return d.toISOString().slice(0, 10)
}
function daysInMonth(first: string): number {
  const [y, m] = first.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export default function PickDates({ today, from, to, eventDates, onApply, onCancel }: {
  today: string
  from: string | null
  to: string | null
  eventDates: Set<string>
  onApply: (from: string, to: string | null) => void
  onCancel: () => void
}) {
  const [month, setMonth] = useState(monthStart(from || today))
  const [selFrom, setSelFrom] = useState<string | null>(from)
  const [selTo, setSelTo] = useState<string | null>(to)
  const ref = useRef<HTMLDivElement>(null)

  // Close on Escape or a click outside.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (ref.current && !ref.current.contains(el) && !el.closest('[data-pick-dates]')) onCancel()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [onCancel])

  function pick(d: string) {
    if (!selFrom || selTo) { setSelFrom(d); setSelTo(null); return }
    if (d < selFrom) { setSelFrom(d); return }
    if (d === selFrom) return
    setSelTo(d)
  }

  const lead = dayOfWeek(month)
  const cells: (string | null)[] = Array(lead).fill(null)
  for (let i = 0; i < daysInMonth(month); i++) cells.push(addDays(month, i))
  const monthName = noonDate(month).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const canGoBack = month > monthStart(today)

  return (
    <div className={s.popover} ref={ref} role="dialog" aria-label="Pick dates">
      <div className={s.calHead}>
        <button className={s.calNav} onClick={() => setMonth(shiftMonth(month, -1))} disabled={!canGoBack} aria-label="Previous month">‹</button>
        <div className={s.calMonth}>{monthName}</div>
        <button className={s.calNav} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">›</button>
      </div>
      <div className={s.calGrid}>
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <div key={i} className={s.calDow} aria-hidden="true">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <span key={`b${i}`} />
          const past = d < today
          const edge = d === selFrom || d === selTo
          const inRange = !!(selFrom && selTo && d > selFrom && d < selTo)
          const cls = [s.calDay, d === today && !edge ? s.calToday : '', edge ? s.calEdge : '', inRange ? s.calInRange : ''].join(' ')
          const label = noonDate(d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
          return (
            <button key={d} className={cls} disabled={past} onClick={() => pick(d)}
              aria-pressed={edge || inRange} aria-label={label + (eventDates.has(d) ? ', has events' : '')}>
              {Number(d.slice(8))}
              {eventDates.has(d) && !past && <span className={s.calDot} aria-hidden="true" />}
            </button>
          )
        })}
      </div>
      <div className={s.calHint}>Dots mark days with events. Tap one day, or a first and last day.</div>
      <div className={s.calActions}>
        <button className={s.btn} onClick={onCancel}>Cancel</button>
        <button className={`${s.btn} ${s.btnDark}`} disabled={!selFrom} onClick={() => selFrom && onApply(selFrom, selTo)}>
          {selFrom ? `Show ${rangeLabel(selFrom, selTo)}` : 'Choose a day'}
        </button>
      </div>
    </div>
  )
}
