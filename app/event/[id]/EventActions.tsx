'use client'

// app/event/[id]/EventActions.tsx
// Buttons on the event page: Add to calendar, Directions, Share, Event
// website, Join online, Contact organizer. Same buttons and wording as an
// opened event in the calendar (app/components/calendar/EventRow.tsx).
// Calendar links are built on the server (app/lib/calendar.ts) so times are
// always correct Pacific time.

import { useEffect, useRef, useState } from 'react'
import { track } from '../../lib/analytics'
import site from '../../components/site/site.module.css'
import s from './event.module.css'

export default function EventActions({ eventId, title, directionsUrl, website, meetingLink, contactCode, googleCalendarUrl, icsUrl }: {
  eventId: string
  title: string
  directionsUrl: string | null
  website: string | null
  meetingLink: string | null
  // Organizer's public contact email, base64-encoded so it isn't sitting in the
  // page as plain text for spam bots. Decoded only when the button is clicked.
  contactCode?: string
  googleCalendarUrl: string
  icsUrl: string
}) {
  const [calOpen, setCalOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const calRef = useRef<HTMLDivElement>(null)
  const url = `https://www.townstir.com/event/${eventId}`

  // Which buttons people use on an event page (no personal data sent).
  const act = (action: string) => track('event_action', { action, event_id: eventId })

  useEffect(() => {
    if (!calOpen) return
    const onDown = (e: MouseEvent) => { if (calRef.current && !calRef.current.contains(e.target as Node)) setCalOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCalOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [calOpen])

  // Phones: the system share sheet (Messages, email, Facebook…). Elsewhere: copy the link.
  async function share() {
    try {
      if (navigator.share) { await navigator.share({ title, url }); act('share_native'); return }
      await navigator.clipboard.writeText(url)
      act('share_copy_link')
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* share sheet closed */ }
  }

  return (
    <div className={s.actions}>
      <div className={site.menuWrap} ref={calRef}>
        <button className={`${site.btn} ${site.btnDark}`} aria-haspopup="menu" aria-expanded={calOpen}
          onClick={() => { if (!calOpen) act('add_to_calendar_opened'); setCalOpen(o => !o) }}>
          Add to calendar
        </button>
        {calOpen && (
          <div className={site.menuList} role="menu">
            <a role="menuitem" href={googleCalendarUrl} target="_blank" rel="noopener noreferrer"
              onClick={() => { act('add_to_calendar_google'); setCalOpen(false) }}>Google Calendar</a>
            <a role="menuitem" href={icsUrl} onClick={() => { act('add_to_calendar_ics'); setCalOpen(false) }}>Apple or Outlook (.ics file)</a>
          </div>
        )}
      </div>
      {directionsUrl && <a className={site.btn} href={directionsUrl} target="_blank" rel="noopener noreferrer" onClick={() => act('directions')}>Directions</a>}
      <button className={site.btn} onClick={share}>{copied ? 'Link copied' : 'Share'}</button>
      {website && <a className={site.btn} href={website} target="_blank" rel="noopener noreferrer" onClick={() => act('website')}>Event website</a>}
      {meetingLink && <a className={site.btn} href={meetingLink} target="_blank" rel="noopener noreferrer" onClick={() => act('join_online')}>Join online</a>}
      {contactCode && (
        <button className={site.btn} onClick={() => {
          act('contact_organizer')
          window.location.href = `mailto:${atob(contactCode)}?subject=${encodeURIComponent(`Question about ${title}`)}`
        }}>Contact organizer</button>
      )}
    </div>
  )
}
