'use client'

// app/components/calendar/EventRow.tsx
// One event in the list. Tap/click opens its details in place (no page
// change); tap again to close. Each event keeps its own page for sharing.

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { googleCalendarUrl, eventIcsUrl, eventPageUrl } from '../../lib/calendar'
import {
  type CalEvent, eventLabels, isFree, needsSignup, plainText, shortDay, tidyTitle,
  timeLabel, whenLong, mapsUrl, townLabel,
} from './display'
import s from './calendar.module.css'

export default function EventRow({ ev, isOpen, showTown, onToggle, onAction }: {
  ev: CalEvent
  isOpen: boolean
  showTown: boolean                 // Marin view: say which town
  onToggle: () => void
  onAction: (action: string) => void
}) {
  const [calOpen, setCalOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const calRef = useRef<HTMLDivElement>(null)
  const panelId = `event-${ev.id}-details`
  const desc = plainText(ev.description)
  const labels = eventLabels(ev)
  const free = isFree(ev)
  const where = [ev.location, ev.address && ev.address !== ev.location ? ev.address : null].filter(Boolean).join(' · ')
  const directions = mapsUrl(ev)
  const cost = ev.cost?.trim() || (free ? 'Free' : '')
  const website = ev.website && /^https?:\/\//i.test(ev.website) ? ev.website : null

  useEffect(() => {
    if (!calOpen) return
    const onDown = (e: MouseEvent) => { if (calRef.current && !calRef.current.contains(e.target as Node)) setCalOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCalOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [calOpen])

  async function share() {
    const url = eventPageUrl(ev.id)
    try {
      if (navigator.share) { await navigator.share({ title: ev.title, url }); onAction('share_native'); return }
      await navigator.clipboard.writeText(url)
      onAction('share_copy_link')
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* share sheet closed */ }
  }

  return (
    <li className={`${s.item} ${isOpen ? s.itemOpen : ''}`}>
      <button className={s.row} onClick={onToggle} aria-expanded={isOpen} aria-controls={panelId}>
        <span className={s.left}>
          <span className={s.when}>
            <span className={s.dayLabel}>{shortDay(ev.date)}</span>
            <span className={s.time}>{timeLabel(ev)}</span>
          </span>
          {free && <span className={s.free}>Free</span>}
        </span>
        <span className={s.mid}>
          <span className={s.title}>{tidyTitle(ev.title)}</span>
          <span className={s.meta}>
            {showTown && ev.town && <><span className={s.townTag}>{townLabel(ev.town)}</span> <span className={s.sep}>·</span> </>}
            {ev.organization && <span className={s.org}>{ev.organization}</span>}
            {ev.organization && ev.location && <> <span className={s.sep}>·</span> </>}
            {ev.location}
            {needsSignup(ev) && <> <span className={s.sep}>·</span> <span className={s.note}>Sign-up required</span></>}
          </span>
          {desc && !isOpen && <span className={s.desc}>{desc}</span>}
        </span>
        <span className={s.right}>
          <span className={s.cats}>
            {labels.map(l => (
              <span key={l.label} className={s.cat}><span className={s.dot} style={{ background: l.color }} aria-hidden="true" />{l.label}</span>
            ))}
          </span>
          <span className={s.details}>
            {isOpen ? 'Close' : 'Details'}
            <svg className={isOpen ? s.chevOpen : ''} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </span>
        </span>
      </button>

      {isOpen && (
        <div className={s.panel} id={panelId}>
          <div className={s.fields}>
            <div className={s.fieldLabel}>When</div><div>{whenLong(ev)}</div>
            {where && <><div className={s.fieldLabel}>Where</div><div>{where}</div></>}
            {cost && <><div className={s.fieldLabel}>Cost</div><div>{cost}</div></>}
          </div>
          {desc && <p className={s.fullDesc}>{desc}</p>}
          <div className={s.actions}>
            <div className={s.calMenu} ref={calRef}>
              <button className={s.btn} style={{ borderWidth: 2, borderColor: 'var(--ink)' }} aria-expanded={calOpen}
                onClick={() => { if (!calOpen) onAction('add_to_calendar_opened'); setCalOpen(o => !o) }}>
                Add to calendar
              </button>
              {calOpen && (
                <div className={s.calMenuList}>
                  <a href={googleCalendarUrl(ev)} target="_blank" rel="noopener noreferrer" onClick={() => { onAction('add_to_calendar_google'); setCalOpen(false) }}>Google Calendar</a>
                  <a href={eventIcsUrl(ev.id)} onClick={() => { onAction('add_to_calendar_ics'); setCalOpen(false) }}>Apple or Outlook (.ics file)</a>
                </div>
              )}
            </div>
            {directions && <a className={s.btn} href={directions} target="_blank" rel="noopener noreferrer" onClick={() => onAction('directions')}>Directions</a>}
            <button className={s.btn} onClick={share}>{copied ? 'Link copied' : 'Share'}</button>
            {website && <a className={s.btn} href={website} target="_blank" rel="noopener noreferrer" onClick={() => onAction('website')}>Event website</a>}
            <Link className={s.fullPage} href={`/event/${ev.id}`} onClick={() => onAction('open_full_page')}>Open full page →</Link>
          </div>
        </div>
      )}
    </li>
  )
}
