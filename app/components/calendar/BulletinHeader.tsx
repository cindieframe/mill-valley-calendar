'use client'

// app/components/calendar/BulletinHeader.tsx
// Header for the "town bulletin" design. On phones the section links fold
// into a menu button. Replaces app/components/Header.tsx when the redesign
// rolls out to the rest of the site.

import Link from 'next/link'
import { useState } from 'react'
import s from './calendar.module.css'

export default function BulletinHeader({ townSlug, townName, eventsHref, onPostEvent }: {
  townSlug: string
  townName: string
  eventsHref: string
  onPostEvent?: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const postHref = `/post-event?town=${encodeURIComponent(townSlug)}`
  const loginHref = `/org/login?town=${encodeURIComponent(townName)}`

  return (
    <header className={s.header}>
      <div className={`${s.wrap} ${s.headerInner}`}>
        <Link href="/" className={s.logo} aria-label="Townstir home">town<em>stir</em></Link>
        <nav className={s.nav} aria-label="Sections">
          <Link href={eventsHref} className={`${s.navLink} ${s.navActive}`} aria-current="page">Events</Link>
          <Link href="/volunteering" className={s.navLink}>Volunteering</Link>
          <Link href="/local-sports" className={s.navLink}>Local sports</Link>
        </nav>
        <Link href={loginHref} className={s.orgLogin}>Organization login</Link>
        <Link href={postHref} className={s.postBtn} onClick={onPostEvent}>+ Post<span className={s.desktopOnly}>&nbsp;an event</span></Link>
        <button className={s.menuBtn} aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(o => !o)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </div>
      {menuOpen && (
        <nav className={s.phoneMenu} aria-label="Menu">
          <Link href="/volunteering">Volunteering</Link>
          <Link href="/local-sports">Local sports</Link>
          <Link href={loginHref}>Organization login</Link>
        </nav>
      )}
    </header>
  )
}
