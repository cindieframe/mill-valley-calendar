'use client'

// app/components/site/SiteHeader.tsx
// The header on every public page (calendar, homepage, event page, post an
// event, org pages…). On phones the section links fold into a menu button.
// Admin and org-dashboard pages still use app/components/Header.tsx.

import Link from 'next/link'
import { useState } from 'react'
import s from './site.module.css'

const DEFAULT_TOWN = { slug: 'mill-valley', name: 'Mill Valley' }

// "Volunteering" is hidden until that board is ready (Dec 2026). To bring it
// back, add { key: 'volunteering', label: 'Volunteering', href: '/volunteering' }.
type Section = 'events' | 'sports'

export default function SiteHeader({ townSlug, townName, active, onPostEvent }: {
  townSlug?: string          // town the visitor is looking at; links keep them there
  townName?: string
  active?: Section           // highlighted section, if any
  onPostEvent?: () => void   // analytics hook for "Post an event"
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const town = townSlug ? { slug: townSlug, name: townName || '' } : DEFAULT_TOWN
  const postHref = `/post-event?town=${encodeURIComponent(town.slug)}`
  const loginHref = town.name ? `/org/login?town=${encodeURIComponent(town.name)}` : '/org/login'
  const sections: { key: Section; label: string; href: string }[] = [
    { key: 'events', label: 'Events', href: `/${town.slug}` },
    // Local sports is hidden until it's ready. To bring it back, add
    // { key: 'sports', label: 'Local sports', href: '/local-sports' },
  ]
  // A single section link says nothing the logo doesn't, so links show only
  // once there are two or more sections. The empty nav still spaces the header.
  const navLinks = sections.length > 1 ? sections : []

  return (
    <header className={s.header}>
      <div className={`${s.wrap} ${s.headerInner}`}>
        <Link href="/" className={s.logo} aria-label="Townstir home">town<em>stir</em></Link>
        <nav className={s.nav} aria-label="Sections">
          {navLinks.map(sec => (
            <Link key={sec.key} href={sec.href} className={`${s.navLink} ${active === sec.key ? s.navActive : ''}`}
              aria-current={active === sec.key ? 'page' : undefined}>{sec.label}</Link>
          ))}
        </nav>
        <Link href={loginHref} className={s.orgLogin}>Organization login</Link>
        <Link href={postHref} className={s.btnAmber} onClick={onPostEvent}>+ Post<span className={s.desktopOnly}>&nbsp;an event</span></Link>
        <button className={s.menuBtn} aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(o => !o)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </div>
      {menuOpen && (
        <nav className={s.phoneMenu} aria-label="Menu">
          {navLinks.map(sec => <Link key={sec.key} href={sec.href}>{sec.label}</Link>)}
          <Link href={loginHref}>Organization login</Link>
        </nav>
      )}
    </header>
  )
}
