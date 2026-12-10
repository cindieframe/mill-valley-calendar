'use client'

// app/event/[id]/BackToCalendar.tsx
// "← Mill Valley events". If the visitor came from Townstir (usually the
// calendar's "Open full page"), go back so their filters and place are kept;
// if they arrived from Google, a shared link etc., open the town calendar.

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import s from './event.module.css'

export default function BackToCalendar({ href, label }: { href: string; label: string }) {
  const router = useRouter()
  return (
    <Link href={href} className={s.back} onClick={e => {
      let fromHere = false
      try { fromHere = !!document.referrer && new URL(document.referrer).origin === window.location.origin } catch { /* bad referrer */ }
      if (fromHere && window.history.length > 1) { e.preventDefault(); router.back() }
    }}>
      ← {label}
    </Link>
  )
}
