// app/event/[id]/page.tsx — one event's own page (/event/123).
// Same look as the calendar: shared header, buttons and fonts
// (app/components/site), and the calendar's own date/label helpers
// (app/components/calendar/display.ts) so both read the same way.
// Rendered on the server and cached by Vercel (refreshed at most every 10 min).

import { cache } from 'react'
import type { Metadata } from 'next'
import { createClient } from '@supabase/supabase-js'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import SiteHeader from '../../components/site/SiteHeader'
import site from '../../components/site/site.module.css'
import { type CalEvent, eventLabels, isFree, mapsUrl, needsSignup, tidyTitle, townLabel } from '../../components/calendar/display'
import { getEventTiming, googleCalendarUrl, eventIcsUrl } from '../../lib/calendar'
import EventActions from './EventActions'
import BackToCalendar from './BackToCalendar'
import s from './event.module.css'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

export const revalidate = 600
// Pages are built on first visit, then cached (no list at deploy time).
export async function generateStaticParams() { return [] }

type Params = { params: Promise<{ id: string }> }

/** One database read per request, shared by the page and its metadata. */
const getEvent = cache(async (id: string) => {
  if (!/^\d+$/.test(id)) return null
  const { data } = await supabase.from('events').select('*').eq('id', id).maybeSingle()
  // Only approved events are public; pending, rejected and hidden ones 404.
  return data && data.status === 'approved' ? data : null
})

type MoreItem = { id: number; title: string; date: string; time: string | null; town: string | null; dates: number }

/**
 * "More from <organization>": its next upcoming events (any town), each title once —
 * a weekly series shows its next date and "+ N more dates". Cached with the page.
 */
const getMoreFrom = cache(async (organization: string, exceptId: number): Promise<MoreItem[]> => {
  const { data } = await supabase.from('events')
    .select('id, title, date, time, town')
    .eq('organization', organization).eq('status', 'approved').is('cancelled_at', null)
    .gte('date', new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }))
    .neq('id', exceptId)
    .order('date').order('time')
    .limit(60)
  const byTitle = new Map<string, MoreItem>()
  for (const r of data || []) {
    const key = String(r.title).trim().toLowerCase()
    const seen = byTitle.get(key)
    if (seen) seen.dates++
    else byTitle.set(key, { ...r, dates: 1 })
  }
  return [...byTitle.values()].slice(0, 5)
})

const shortDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

const longDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
const shortDatePT = (iso: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' })
const slugify = (town: string) => town.trim().toLowerCase().replace(/\s+/g, '-')

/** Description as paragraphs: blank lines split paragraphs, single newlines stay. Tags removed. */
function paragraphs(text: string): string[][] {
  return text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .split(/\n\s*\n/).map(p => p.split('\n').map(l => l.trim()).filter(Boolean)).filter(p => p.length)
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const ev = await getEvent((await params).id)
  if (!ev) return { title: 'Event not found' }
  const where = ev.town ? ` in ${townLabel(ev.town)}` : ''
  const description = `${longDate(ev.date)}${ev.time ? ' · ' + ev.time : ''}${ev.location ? ' · ' + ev.location : ''}. ${ev.description || ''}`.slice(0, 160)
  const title = `${tidyTitle(ev.title)}${where}`
  const url = `https://www.townstir.com/event/${ev.id}`
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: 'Townstir', type: 'website' },
    twitter: { card: 'summary', title, description },
  }
}

export default async function EventPage({ params }: Params) {
  const ev = await getEvent((await params).id)
  if (!ev) notFound()

  const cats: string[] = ev.category ? ev.category.split(',').map((c: string) => c.trim()) : []
  const calEv: CalEvent = { ...ev, cats }
  const labels = eventLabels(calEv)
  const free = isFree(calEv) || /^\s*free\b/i.test(ev.cost || '')
  const townSlug = ev.town ? slugify(ev.town) : 'marin'
  const townName = ev.town ? townLabel(slugify(ev.town)) : 'Marin County'
  const timing = getEventTiming(ev)
  const sourceUrl = typeof ev.website === 'string' && /^https?:\/\//i.test(ev.website) ? ev.website : ''
  const meetingLink = typeof ev.meeting_link === 'string' && /^https?:\/\//i.test(ev.meeting_link) ? ev.meeting_link : null
  const time = ev.time ? (ev.end_time ? `${ev.time} – ${ev.end_time}` : ev.time) : 'All day'
  const cost = ev.cost?.trim() || (free ? 'Free' : '')
  const desc = ev.description ? paragraphs(ev.description) : []
  const orgSlug = ev.organization?.toLowerCase().replace(/ /g, '-')
  const eventStatus = ev.cancelled_at || /\b(cancel+ed)\b/i.test(ev.title) ? 'https://schema.org/EventCancelled'
    : /\bpostponed\b/i.test(ev.title) ? 'https://schema.org/EventPostponed'
    : 'https://schema.org/EventScheduled'
  // "Last verified": when the organizer's own calendar last listed it (feed events),
  // otherwise when it was posted to Townstir.
  const verifiedNote = ev.last_verified_at
    ? `Checked against ${ev.listed_by || ev.organization || 'the organizer'}’s calendar on ${shortDatePT(ev.last_verified_at)}.`
    : ev.created_at ? `Posted to Townstir on ${shortDatePT(ev.created_at)}.` : ''
  const placeLabel = ev.town ? `${townName}, CA` : 'Marin County, CA'
  const more = ev.organization ? await getMoreFrom(ev.organization, ev.id) : []
  // Past events keep their page (Dec 17): a note at the top, no calendar buttons,
  // and what's coming up from the same organization.
  const isPast = ev.date < new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

  return (
    <div className={site.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Event',
        name: ev.title,
        startDate: timing.allDay ? timing.startDate : timing.startIsoPacific,
        endDate: timing.allDay ? undefined : timing.endIsoPacific,
        location: { '@type': 'Place', name: ev.location || placeLabel, address: ev.address || placeLabel },
        description: ev.description || '',
        organizer: { '@type': 'Organization', name: ev.organization },
        url: `https://www.townstir.com/event/${ev.id}`,
        ...(sourceUrl ? { sameAs: sourceUrl } : {}),
        ...(ev.image_url ? { image: [ev.image_url] } : {}),
        ...(free ? {
          isAccessibleForFree: true,
          offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD', url: sourceUrl || `https://www.townstir.com/event/${ev.id}` },
        } : {}),
        eventStatus,
        eventAttendanceMode: meetingLink ? 'https://schema.org/OnlineEventAttendanceMode' : 'https://schema.org/OfflineEventAttendanceMode',
      }) }} />

      <SiteHeader townSlug={townSlug} townName={townName} active="events" />

      <main className={`${site.narrow} ${s.main}`}>
        <BackToCalendar href={`/${townSlug}`} label={`${townName} events`} />

        {ev.image_url && (
          <div className={s.image}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={ev.image_url} alt="" className={s.imageBlur} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={ev.image_url} alt={ev.title} className={s.imageMain} />
          </div>
        )}

        {labels.length > 0 && (
          <div className={s.cats}>
            {labels.map(l => <span key={l.label} className={s.cat}><span className={s.dot} style={{ background: l.color }} aria-hidden="true" />{l.label}</span>)}
          </div>
        )}

        {isPast && (
          <p className={s.pastBanner}>
            This event has passed. {more.length > 0
              ? <a href="#more-from">See what’s coming up from {ev.organization}</a>
              : <Link href={`/${townSlug}`}>See what’s coming up in {townName}</Link>}
          </p>
        )}
        {ev.cancelled_at && <p className={s.cancelledBanner}>Cancelled by the organizer</p>}
        <h1 className={s.title}>{tidyTitle(ev.title)}</h1>

        {ev.organization && (
          <p className={s.byline}>
            {ev.listed_by ? (
              // Put on by the host, listed by an aggregator (chamber, city calendar).
              <>Presented by <Link className={s.org} href={`/org/${orgSlug}`}>{ev.organization}</Link> · via {ev.listed_by}</>
            ) : ev.is_aggregator ? (
              // Older aggregator events (before Dec 16): host kept separately.
              <>
                {ev.extracted_organizer && (
                  <><Link className={s.org} href={`/org/${encodeURIComponent(ev.extracted_organizer.toLowerCase().replace(/ /g, '-'))}`}>{ev.extracted_organizer}</Link>{' · '}</>
                )}
                via {ev.organization}
              </>
            ) : (
              <>Presented by <Link className={s.org} href={`/org/${orgSlug}`}>{ev.organization}</Link></>
            )}
            {ev.verified && <span className={s.verified}>✓ Verified</span>}
          </p>
        )}

        <dl className={s.facts}>
          <div className={s.fact}><dt className={s.factLabel}>When</dt><dd>{longDate(ev.date)}<span className={s.factSub}>{time}</span></dd></div>
          {(ev.location || ev.address) && (
            <div className={s.fact}><dt className={s.factLabel}>Where</dt>
              <dd>{ev.location || ev.address}{ev.location && ev.address && ev.address !== ev.location && <span className={s.factSub}>{ev.address}</span>}</dd></div>
          )}
          <div className={s.fact}><dt className={s.factLabel}>Cost</dt>
            <dd>{cost ? <span className={free ? s.free : undefined}>{cost}</span>
              : sourceUrl ? <a className={site.link} href={sourceUrl} target="_blank" rel="noopener noreferrer">See the organizer’s listing</a>
              : 'Ask the organizer'}
              {needsSignup(calEv) && <span className={`${s.factSub} ${s.note}`}>Sign-up required</span>}
            </dd></div>
          {ev.age && <div className={s.fact}><dt className={s.factLabel}>Ages</dt><dd>{ev.age}</dd></div>}
        </dl>

        {!isPast && <EventActions
          eventId={String(ev.id)}
          title={ev.title}
          directionsUrl={mapsUrl(calEv)}
          website={sourceUrl || null}
          meetingLink={meetingLink}
          contactCode={ev.contact_email ? Buffer.from(ev.contact_email).toString('base64') : undefined}
          googleCalendarUrl={googleCalendarUrl(ev)}
          icsUrl={eventIcsUrl(ev.id)}
        />}

        {desc.length > 0 && (
          <div className={s.desc}>
            {desc.map((p, i) => <p key={i}>{p.map((line, j) => <span key={j}>{line}{j < p.length - 1 && <br />}</span>)}</p>)}
          </div>
        )}

        {more.length > 0 && (
          <section className={s.more} aria-labelledby="more-from">
            <h2 id="more-from" className={s.moreHeading}>{isPast ? 'Coming up from' : 'More from'} {ev.organization}</h2>
            <ul className={s.moreList}>
              {more.map(m => (
                <li key={m.id}>
                  <Link className={s.moreItem} href={`/event/${m.id}`}>
                    <span className={s.moreDate}>{shortDay(m.date)}{m.time && !/^all day$/i.test(m.time) ? ` · ${m.time}` : ''}</span>
                    <span className={s.moreTitle}>{tidyTitle(m.title)}</span>
                    {(m.dates > 1 || (m.town && m.town !== ev.town)) && (
                      <span className={s.moreSub}>
                        {[m.dates > 1 ? `+ ${m.dates - 1} more date${m.dates > 2 ? 's' : ''}` : '', m.town && m.town !== ev.town ? m.town : ''].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(sourceUrl || verifiedNote) && (
          <div className={s.source}>
            {sourceUrl && (
              <>
                <a className={site.link} href={sourceUrl} target="_blank" rel="noopener noreferrer">
                  See the original listing{(ev.listed_by || ev.organization) ? ` from ${ev.listed_by || ev.organization}` : ''} →
                </a>
                <div className={s.sourceNote}>Check there for the final time, price and registration.</div>
              </>
            )}
            {verifiedNote && <div className={s.sourceNote} style={{ marginTop: sourceUrl ? 8 : 0 }}>{verifiedNote}</div>}
          </div>
        )}
      </main>
    </div>
  )
}
