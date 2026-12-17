import { NextRequest, NextResponse } from 'next/server'
import { STRUCTURED_METHODS } from '../../../../lib/eventMatch'
import { supabaseAdmin as supabase } from '../../../../lib/supabaseAdmin'
import { requireAdmin, canManageTown, forbiddenTown } from '../../../../lib/adminAuth'
import { syncFeed, removeFeed, extractPages, stopAiSource, findSourceOrg, aiSourcePages } from '../../../../lib/sourceActions'
import { looksLikeMeeting } from '../../../../lib/approval'
import { importStructured, removeStructuredSource } from '../../../../lib/sourceAdd'

// Admin → Sources: one source's buttons.
// Body: { id, action }
//   trust / untrust     Trusted sources' new events are approved automatically
//                       unless a check holds them (app/lib/approval.ts).
//   approve_pending     Approve this source's upcoming pending events that pass the
//                       checks (for events that arrived before it was trusted).
//   pause / resume      Paused sources aren't checked automatically (app/lib/autoChecks.ts).
//   check               Check now: feeds re-import; AI pages are read again.
//   remove              Feeds: disconnect + delete events only it lists.
//                       AI pages: stop reading them (org + events stay).
export const maxDuration = 300

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if (auth.response) return auth.response

  const { id, action } = await request.json().catch(() => ({}))
  if (!id || !action) return NextResponse.json({ error: 'id and action required' }, { status: 400 })

  const { data: source } = await supabase
    .from('sources')
    .select('id, town, organization, method, urls, status, trusted, is_aggregator, legacy_feed_id')
    .eq('id', id)
    .maybeSingle()
  if (!source) return NextResponse.json({ error: 'Source not found' }, { status: 404 })
  if (!(await canManageTown(auth.admin, source.town))) return forbiddenTown(source.town)

  const isFeed = source.legacy_feed_id != null
  const isAi = source.method === 'ai_page'
  const isStructured = STRUCTURED_METHODS.includes(source.method)   // read without AI

  switch (action) {
    case 'trust':
    case 'untrust': {
      const trusted = action === 'trust'
      const { error } = await supabase.from('sources').update({ trusted }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true, trusted })
    }

    case 'approve_pending': {
      // Upcoming pending events this source lists, that pass the same checks a new
      // event from a trusted source would: no hold reason, has a time, not meeting-like.
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
      const { data: rows, error } = await supabase
        .from('event_sources')
        .select('events!inner(id, title, time, status, date, review_reason, town)')
        .eq('source_id', id)
        .eq('events.status', 'pending')
        .gte('events.date', today)
        .limit(2000)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      const pending = (rows || []).map((r: any) => r.events).filter(Boolean)
      const passing = pending.filter((e: any) =>
        !e.review_reason && (e.time || '').trim() && !looksLikeMeeting(e.title) && e.town === source.town
      )
      const ids = passing.map((e: any) => e.id)
      for (let i = 0; i < ids.length; i += 200) {
        const { error: upErr } = await supabase.from('events').update({ status: 'approved' }).in('id', ids.slice(i, i + 200))
        if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })
      }
      return NextResponse.json({ ok: true, approved: ids.length, stillPending: pending.length - ids.length })
    }

    case 'pause':
    case 'resume': {
      const status = action === 'pause' ? 'paused' : 'active'
      const { error } = await supabase.from('sources').update({ status }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      // The old Connected feeds tab and /api/sync-feeds still read ical_feeds.active.
      if (isFeed) await supabase.from('ical_feeds').update({ active: status === 'active' }).eq('id', source.legacy_feed_id)
      return NextResponse.json({ ok: true, status })
    }

    case 'check': {
      if (isFeed) {
        const { data: feed } = await supabase.from('ical_feeds').select('id, organization, url, town').eq('id', source.legacy_feed_id).maybeSingle()
        if (!feed) return NextResponse.json({ error: 'Its feed is no longer connected.' }, { status: 404 })
        const result = await syncFeed(feed, source.town)
        return NextResponse.json({ kind: 'feed', ...result.body }, { status: result.status })
      }
      if (isAi) {
        const org = await findSourceOrg(source.organization)
        const pages = aiSourcePages(org, source.urls)
        if (!pages.length) return NextResponse.json({ error: 'This source has no pages to read.' }, { status: 400 })
        const { pageResults, anySucceeded } = await extractPages({
          organization: source.organization, town: source.town, isAggregator: source.is_aggregator, pages,
        })
        if (org && anySucceeded) await supabase.from('organizations').update({ last_extracted_at: new Date().toISOString() }).eq('id', org.id)
        const sum = (k: string) => pageResults.reduce((n, r) => n + (r.body?.[k] || 0), 0)
        const errors = pageResults.flatMap(r => [r.body?.error, ...(r.body?.errors || [])].filter(Boolean))
        return NextResponse.json(
          { kind: 'ai', imported: sum('imported'), skipped: sum('skipped'), updated: sum('updated'), errors, error: anySucceeded ? undefined : 'None of the pages could be read.' },
          { status: anySucceeded ? 200 : 502 },
        )
      }
      if (isStructured) {
        const r = await importStructured(source)
        if (r.error) return NextResponse.json({ error: r.error }, { status: 502 })
        // found = upcoming events the source lists; skipped = already on Townstir (or past/auto-rejected)
        return NextResponse.json({ kind: 'structured', found: r.found, imported: r.imported, updated: r.updated, skipped: r.skipped || 0 })
      }
      return NextResponse.json({ error: 'Sweetwater updates arrive by email — paste the email under Import.' }, { status: 400 })
    }

    case 'remove': {
      if (isFeed) {
        const result = await removeFeed(source.legacy_feed_id)
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })
        return NextResponse.json({ ok: true, eventsDeleted: result.eventsDeleted, eventsKept: result.eventsKept })
      }
      if (isAi) {
        const org = await findSourceOrg(source.organization)
        if (org) {
          const { error } = await stopAiSource(org, source.town)
          if (error) return NextResponse.json({ error }, { status: 500 })
        } else {
          await supabase.from('sources').delete().eq('id', id)
        }
        return NextResponse.json({ ok: true, eventsDeleted: 0, eventsKept: 0 })
      }
      if (isStructured) {
        const result = await removeStructuredSource(source.id)
        if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })
        return NextResponse.json({ ok: true, eventsDeleted: result.eventsDeleted, eventsKept: result.eventsKept })
      }
      return NextResponse.json({ error: 'The Sweetwater email import can’t be removed here.' }, { status: 400 })
    }
  }
  return NextResponse.json({ error: `Unknown action "${action}"` }, { status: 400 })
}
