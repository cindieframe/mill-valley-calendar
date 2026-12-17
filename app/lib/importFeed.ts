import { fetchSource } from './fetchSource'
import { findVenueAddress } from './venueLookup'
import { loadSkipTitles } from './skipTitles'
import { cleanTitle } from './htmlText'
import { supabaseAdmin as supabase } from './supabaseAdmin'
import { shouldAutoReject, AUTO_REJECT_NOTE, isNotSpecial, notSpecialNote } from './moderation'
import {
  findSquarespaceEventList,
  isSquarespaceEventList,
  parseSquarespaceEvents,
  SQUARESPACE_UID_PREFIX,
} from './squarespace'
import { resolveTown } from './towns'
import { categorizeEvent } from './categorize'
import { todayPT } from './dates'
import { fetchEventDetails, needsDescription } from './eventDetails'
import { ensureSource, createMatcher, changesFromSource, readCancellation, markSourceChecked, type Snapshot } from './eventMatch'
import { decideNewEvent, isSourceTrusted, loadTownDirectory } from './approval'
import { splitVenue } from './eventPlace'
import { resolveHost, icalOrganizer } from './eventHost'


// Returns the UTC offset in ms for America/Los_Angeles at a given UTC date
function getPacificOffsetMs(utcDate: Date): number {
  const utcStr = utcDate.toLocaleString('en-US', { timeZone: 'UTC' })
  const ptStr = utcDate.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })
  return new Date(utcStr).getTime() - new Date(ptStr).getTime()
}

// Parse a DTSTART or DTEND value given the TZID found in the block
function parseICalDate(value: string, tzid: string | null): Date {
  const isoStr = value.replace(
    /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2}).*/,
    '$1-$2-$3T$4:$5:$6'
  )

  if (tzid === 'America/Los_Angeles') {
    const tempDate = new Date(isoStr + 'Z')
    return new Date(tempDate.getTime() + getPacificOffsetMs(tempDate))
  }

  if (value.endsWith('Z')) {
    return new Date(isoStr + 'Z')
  }

  // No TZID, no Z — treat as Pacific (legacy feeds)
  const tempDate = new Date(isoStr + 'Z')
  return new Date(tempDate.getTime() + getPacificOffsetMs(tempDate))
}

// Feed description → calendar text. Drops bare links and #hashtags (clutter on a
// calendar) and shop boilerplate ("Add to cart", prices); keeps the organizer's
// line breaks, emails and @handles (often the only contact). Only lines marked
// as list items (-, *, •, 1.) become bullets.
// legacy = the cleanup used before Dec 13 (stripped emails/handles, bulleted every
// line); kept only to recognize descriptions saved by it.
function cleanDescription(raw: string, legacy = false): string {
  const cleaned = legacy
    ? raw.replace(/https?:\/\/\S+/g, '').replace(/#\S+/g, '').replace(/@\S+/g, '')
    : raw.replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#[A-Za-z][\w-]*/g, '$1')

  const junkPatterns =
    /add to cart|choose an option|sign up today|enroll|quantity|price range|materials fee|non-member|ohca member|see organizer|\$\d+\.\d+/i

  const cleanParagraphs: string[] = []
  for (const para of cleaned.split(/\n{2,}/)) {
    const lines = para.split('\n').map(l => l.trim()).filter(l => l.replace(/[\s\u00a0•]/g, '').length > 0)
    const cleanLines: string[] = []
    let hitJunk = false
    for (const line of lines) {
      if (junkPatterns.test(line)) { hitJunk = true; break }
      cleanLines.push(line)
    }
    if (cleanLines.length > 0) {
      cleanParagraphs.push(legacy
        ? (cleanLines.length > 1 ? cleanLines.map(l => `• ${l}`).join('\n') : cleanLines[0])
        : cleanLines.map(l => l.replace(/^(?:[-*•▪◦]|\d+[.)])\s+/, '• ')).join('\n'))
    }
    if (hitJunk) break
  }
  return cleanParagraphs.join('\n\n').trim()
}

// Parse iCal text into event objects
export function parseICal(text: string) {
  const events: any[] = []
  const eventBlocks = text.split('BEGIN:VEVENT')

  for (let i = 1; i < eventBlocks.length; i++) {
    const block = eventBlocks[i]

    // Unfold iCal line folding: lines wrapped with newline + space/tab are continuations
    const unfoldedBlock = block.replace(/\r?\n[ \t]/g, '')

    const get = (field: string) => {
      const match = unfoldedBlock.match(new RegExp(`${field}[^:]*:([^\r\n]+)`))
      return match ? match[1].trim() : ''
    }

    const dtstart = get('DTSTART')
    const dtend = get('DTEND')
    const summary = get('SUMMARY').replace(/\\([,;\\])/g, '$1').replace(/\\n/gi, ' ').trim()

    // Strip HTML entities FIRST, then convert iCal escape sequences
    const rawDescField = get('DESCRIPTION')
      .replace(/&nbsp\\;/g, ' ')   // iCal-escaped &nbsp\; (WordPress/Events Calendar)
      .replace(/&nbsp;/g, ' ')     // standard &nbsp;
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#\d+;/g, '')
      .replace(/\\n/g, '\n')
      .replace(/\\,/g, ',')

    const descIsUrl = /^https?:\/\/\S+$/.test(rawDescField.trim())
    const url = descIsUrl
      ? rawDescField.trim()
      : get('URL').startsWith('http')
      ? get('URL')
      : ''

    const description = descIsUrl ? '' : cleanDescription(rawDescField)
    // What the importer before Dec 13 saved, so untouched old descriptions can be
    // recognized and replaced with the better cleanup (edits never match).
    const legacyDescription = descIsUrl ? '' : cleanDescription(rawDescField, true)
    const location = get('LOCATION').replace(/\\,/g, ',').replace(/<[^>]+>/g, '').trim()
    const image = get('IMAGE') || get('X-IMAGE') || ''
    const uid = get('UID') || ''
    const cancel = readCancellation(summary, description, get('STATUS'))

    if (!summary || !dtstart) continue

    let dateStr = ''
    let timeStr = '12:00 PM'
    let endTimeStr = ''

    if (dtstart.includes('T')) {
      const tzidMatch = unfoldedBlock.match(/DTSTART;TZID=([^:]+):/)
      const tzid = tzidMatch ? tzidMatch[1].trim() : null

      const date = parseICalDate(dtstart, tzid)

      dateStr = date.toLocaleDateString('en-CA', {
        timeZone: 'America/Los_Angeles',
      })

      timeStr = date.toLocaleTimeString('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })

      if (dtend && dtend.includes('T')) {
        const endDate = parseICalDate(dtend, tzid)
        endTimeStr = endDate.toLocaleTimeString('en-US', {
          timeZone: 'America/Los_Angeles',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
      }
    } else {
      dateStr = dtstart.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')
      timeStr = 'All day'
    }

    if (dateStr < todayPT()) continue

    events.push({ summary: cancel.title, cancelled: cancel.cancelled, description, legacyDescription, rawDescription: get('DESCRIPTION').slice(0, 300), location, organizer: icalOrganizer(unfoldedBlock), dateStr, timeStr, endTimeStr, url, image, uid })
  }

  events.sort((a, b) => new Date(a.dateStr).getTime() - new Date(b.dateStr).getTime())

  return events
}

export type ImportFeedResult = { status: number; body: any }

// Shape a result like NextResponse.json(body, { status }) without depending on
// Next — the route turns it into a response; sync-feeds reads it directly.
/** True when `saved` is a cut-short copy of `full`: a non-empty, shorter start of it. */
export function isTruncatedVersion(saved: string | null | undefined, full: string): boolean {
  const norm = (t: string) => t.replace(/[•\s]+/g, ' ').trim()
  const a = norm(saved || ''), b = norm(full)
  return a.length > 0 && a.length < b.length && b.startsWith(a)
}

function respond(body: any, init?: { status?: number }): ImportFeedResult {
  return { status: init?.status ?? 200, body }
}

// Missing descriptions: for this feed's upcoming events whose description is empty
// or too thin, read the event's own page (events.website) once. Each event is
// checked only once (details_checked_at), so a page with nothing useful isn't
// re-read every day; those events are counted as "need a description" in Admin.
// Never overwrites a description someone wrote: it only fills ones still thin.
// A few events per feed per run keeps the daily sync within its time limit; the
// rest are picked up on the next runs, soonest events first.
const DETAILS_PER_RUN = 6          // daily sync: every feed in one run, so a few each
const DETAILS_CONCURRENCY = 3

async function fillMissingDetails(feedId: number, town: string, limit = DETAILS_PER_RUN): Promise<{ added: number; notFound: number; problem: string | null; remaining: number }> {
  const { data: candidates, error } = await supabase
    .from('events')
    .select('id, title, date, description, cost, website, status, organization, location')
    .eq('feed_id', feedId)
    .in('status', ['approved', 'pending'])
    .is('details_checked_at', null)
    .gte('date', todayPT())
    .neq('website', '')
    .order('date')
    .limit(300)
  if (error) {
    // Column not added yet (migration not run) — skip quietly; imports still work.
    console.warn('Missing-details check skipped:', error.message)
    return { added: 0, notFound: 0, problem: null, remaining: 0 }
  }
  const now = new Date().toISOString()
  const thin = (candidates || []).filter(e => needsDescription(e.description, e.title))
  // Events with good descriptions: mark checked so they aren't selected again.
  const fine = (candidates || []).filter(e => !needsDescription(e.description, e.title)).map(e => e.id)
  for (let i = 0; i < fine.length; i += 200) {
    await supabase.from('events').update({ details_checked_at: now }).in('id', fine.slice(i, i + 200))
  }

  let added = 0, notFound = 0
  let problem: string | null = null   // first reason a page gave nothing, for Admin
  const batch = thin.slice(0, limit)
  const remaining = thin.length - batch.length
  const pageCache = new Map<string, Promise<Awaited<ReturnType<typeof fetchEventDetails>>>>()
  for (let i = 0; i < batch.length; i += DETAILS_CONCURRENCY) {
    await Promise.all(batch.slice(i, i + DETAILS_CONCURRENCY).map(async ev => {
      if (!pageCache.has(ev.website)) pageCache.set(ev.website, fetchEventDetails({ url: ev.website, title: ev.title, date: ev.date }))
      const result = await pageCache.get(ev.website)
      const found = result?.found ?? null
      if (!found?.description && !problem) problem = `${ev.title}: ${result?.problem || 'nothing found'}`
      // Couldn't open the page or the AI call failed: try again on the next sync
      // instead of marking it checked. (Only a page that was read counts.)
      const transient = !found && !!result?.problem && /couldn't open|AI request failed/.test(result.problem)
      if (transient) { notFound++; return }
      const update: Record<string, any> = { details_checked_at: now }
      if (found?.description) update.description = found.description
      if (found?.cost && !(ev.cost || '').trim()) update.cost = found.cost
      // Pending events were categorized from the title alone — redo it with the
      // description. Approved events keep their categories (an admin may have set them).
      if (found?.description && ev.status === 'pending') {
        const { categories, tags, ok } = await categorizeEvent({
          title: ev.title, description: found.description, organization: ev.organization, location: ev.location, town,
        })
        if (ok) { update.category = categories; update.tags = tags }
      }
      const { error: updateError } = await supabase.from('events').update(update).eq('id', ev.id)
      if (updateError) return
      if (found?.description) added++
      else notFound++
    }))
  }
  return { added, notFound, problem, remaining }
}

// Imports (or re-syncs) one iCal feed or Squarespace events page.
// No auth here: callers (api/import-ical, api/extract-events, api/sync-feeds)
// must check who is asking before calling this.
// fileText: the contents of an .ics file uploaded by an admin, for sites that
// block Townstir's server. Same import rules, but nothing is downloaded and no
// feed is registered (there's nothing to sync from), so "removed by source"
// checks don't run. feedUrl is then optional, kept only as the org's website.
// detailsLimit: how many missing descriptions to fill this run (Sync now passes more
// than the daily sync, since an admin is waiting for the result).
export async function importFeed(params: { feedUrl: string; organization: string; town: unknown; fileText?: string; detailsLimit?: number }): Promise<ImportFeedResult> {
  try {
    const { feedUrl, organization, town: rawTown, fileText, detailsLimit } = params
    const fromFile = typeof fileText === 'string'

    if ((!feedUrl && !fromFile) || !organization) {
      return respond({ error: 'feedUrl and organization required' }, { status: 400 })
    }

    // Town is required and must exist in the towns table — never defaulted.
    const town = await resolveTown(rawTown)
    if (!town) {
      return respond({
        error: rawTown ? `Unknown town "${rawTown}". Add it under Admin → Towns first.` : 'town required',
      }, { status: 400 })
    }

    let feedText: string
    if (fromFile) {
      if (!fileText!.includes('BEGIN:VCALENDAR')) {
        return respond({ error: "That file isn't a calendar (.ics) file." }, { status: 400 })
      }
      feedText = fileText!
    } else {
      const fetched = await fetchSource(feedUrl)
      if (!fetched.ok) {
        return respond({
          error: `Could not fetch the feed: ${fetched.problem}. If the address downloads a calendar file in your browser, the site is blocking Townstir — download the file and use "Upload .ics file" instead.`,
        }, { status: 400 })
      }
      feedText = fetched.text
    }

    // A source is either a real iCal feed, or a Squarespace events page
    // (read directly from the public page — see app/lib/squarespace.ts)
    let sourceUrl: string = feedUrl
    let isSquarespace = false
    let events: any[] = []

    if (feedText.includes('BEGIN:VCALENDAR')) {
      events = parseICal(feedText)
    } else {
      const listUrl = isSquarespaceEventList(feedText)
        ? feedUrl
        : await findSquarespaceEventList(feedUrl, feedText)
      if (!listUrl) {
        return respond({
          error: 'That URL is not an iCal feed or a Squarespace events page.',
        }, { status: 400 })
      }
      isSquarespace = true
      sourceUrl = listUrl
      let pageHtml = feedText
      if (listUrl !== feedUrl) {
        const page = await fetchSource(listUrl)
        if (!page.ok) {
          return respond({ error: `Could not fetch the Squarespace events page: ${page.problem}` }, { status: 400 })
        }
        pageHtml = page.text
      }
      events = parseSquarespaceEvents(pageHtml, listUrl)
    }

    // Nothing upcoming is normal for seasonal orgs (e.g. Friends of Mt Tam in winter):
    // a valid feed is still connected, and the daily sync picks up new events when
    // they're posted. (The "removed by source" check below needs a non-empty feed.)
    const emptyFeed = events.length === 0

    const { data: matchingOrg } = await supabase
      .from('organizations')
      .select('id, name, canonical_name')
      .ilike('canonical_name', organization)
      .single()

    const { data: exactOrg } = !matchingOrg
      ? await supabase
          .from('organizations')
          .select('id, name, canonical_name')
          .ilike('name', organization)
          .single()
      : { data: null }

    const linkedOrg = matchingOrg || exactOrg

    if (linkedOrg && !linkedOrg.canonical_name) {
      await supabase
        .from('organizations')
        .update({ canonical_name: organization })
        .eq('id', linkedOrg.id)
    }

    const displayName = linkedOrg ? linkedOrg.name : organization

    // Register the source once, before importing, so every event can carry
    // its feed_id. ical_feeds.url is unique; http/https variants count as
    // the same feed. A feed already connected to a different town is refused
    // rather than silently imported into the wrong calendar.
    const now = new Date().toISOString()
    const altUrl = sourceUrl.startsWith('https://')
      ? sourceUrl.replace(/^https:\/\//, 'http://')
      : sourceUrl.replace(/^http:\/\//, 'https://')
    const { data: existingFeeds, error: feedLookupError } = fromFile
      ? { data: null, error: null }
      : await supabase
          .from('ical_feeds')
          .select('id, town, organization')
          .in('url', [sourceUrl, altUrl])
          .limit(1)
    if (feedLookupError) {
      console.error('Feed lookup failed:', feedLookupError)
      return respond({ error: 'Could not save feed' }, { status: 500 })
    }

    let feedId: number | null = null
    if (fromFile) {
      // Uploaded file: nothing to sync from, so no feed is registered.
    } else if (existingFeeds && existingFeeds.length > 0) {
      const existing = existingFeeds[0]
      const existingTown = await resolveTown(existing.town)
      if (existingTown && existingTown !== town) {
        return respond({
          error: `This feed is already connected for ${existingTown} (as "${existing.organization}").`,
        }, { status: 409 })
      }
      feedId = existing.id
      // Normalizes legacy town values like "mill-valley"; never changes active/paused.
      await supabase.from('ical_feeds').update({ town, last_synced: now }).eq('id', feedId)
    } else {
      const { data: newFeed, error: feedInsertError } = await supabase
        .from('ical_feeds')
        .insert([{ url: sourceUrl, organization, town, active: true, last_synced: now }])
        .select('id')
        .single()
      if (feedInsertError || !newFeed) {
        console.error('Feed insert failed:', feedInsertError)
        return respond({ error: 'Could not save feed' }, { status: 500 })
      }
      feedId = newFeed.id
    }

    let imported = 0
    let skipped = 0
    let updated = 0
    let restored = 0
    let adopted = 0     // events from AI / by hand that this feed took over
    let descriptionsFixed = 0
    // First saved description that is shorter than the feed's but NOT its start —
    // reported so a mismatch (e.g. text cleaned differently) is visible, not silent.
    let descriptionMismatch: { title: string; saved: string; feed: string } | null = null
    // Diagnostics: up to 3 saved descriptions that look cut off (no ending punctuation),
    // with what the feed sends, so a short description can be traced to its cause.
    const descriptionSamples: { title: string; matchedBy: string; saved: string; feed: string; raw: string }[] = []
    const looksCut = (t: string | null | undefined) => !!t && !/[.!?)"”’…:]\s*$/.test(t.trim())
    const sample = (ev: any, matchedBy: string, saved: string | null) => {
      if (descriptionSamples.length < 3 && looksCut(saved)) {
        descriptionSamples.push({ title: ev.summary, matchedBy, saved: (saved || '').slice(0, 200), feed: (ev.description || '').slice(0, 200), raw: ev.rawDescription || '' })
      }
    }
    const results = []

    // The `sources` row this feed belongs to (part 1 copied existing feeds; a
    // feed connected since then is added here). null = tables not set up yet.
    const sourceId = fromFile ? null : await ensureSource({
      town, organization, method: isSquarespace ? 'squarespace' : 'ical', urls: [sourceUrl], legacyFeedId: feedId,
    })
    let cancelled = 0
    let autoApproved = 0
    let held = 0
    // Approval rules (app/lib/approval.ts): trusted source + no checks tripped → approved.
    const [trusted, directory, isAggregator] = await Promise.all([
      isSourceTrusted(sourceId),
      loadTownDirectory(),
      // A source that lists other organizations' events (chamber, city calendar):
      // each new event is credited to its real host (app/lib/eventHost.ts).
      sourceId == null ? false : supabase.from('sources').select('is_aggregator').eq('id', sourceId).maybeSingle()
        .then(r => r.data?.is_aggregator === true),
    ])
    // Everything matching needs, loaded once (not per event).
    const matcher = await createMatcher({
      sourceId, town, dates: events.map((e: any) => e.dateStr), uids: events.map((e: any) => e.uid),
    })
    // Titles this source had rejected before (app/lib/skipTitles.ts): skipped, no AI call.
    const skip = await loadSkipTitles(sourceId)

    for (const ev of events) {
      try {
        if (ev.summary) ev.summary = cleanTitle(ev.summary)
        // A title like "Canceled: Teen Advisory Board" is the event, cancelled.
        const cancel = readCancellation(ev.summary, ev.description)
        const title = cancel.title
        const isCancelled = ev.cancelled === true || cancel.cancelled
        const snapshot: Snapshot = {
          title, date: ev.dateStr, time: ev.timeStr || null, end_time: ev.endTimeStr || null, description: ev.description || null,
        }

        // Matching runs BEFORE auto-moderation, so an event rejected earlier isn't
        // inserted again as a new rejected copy on every sync.
        if (matcher.isRejectedUid(ev.uid)) { skipped++; continue }

        // Venue name and street address, split and tidied (app/lib/eventPlace.ts).
        const place = splitVenue(ev.location, ev.address)
        const current = matcher.match({ externalUid: ev.uid || null, title, date: ev.dateStr, time: ev.timeStr, ...place })

        if (current) {
          const update: Record<string, unknown> = {}
          // Back in the source after being hidden as "removed by source" and not yet
          // reviewed → restore it automatically.
          if (current.status_before_removal) {
            Object.assign(update, { status: current.status_before_removal, status_before_removal: null, removed_from_source_at: null })
            current.status = current.status_before_removal
            restored++
          }
          // Link to this feed if nothing else owns it (AI / by hand / pre-feed_id import).
          if (current.feed_id == null && feedId != null) update.feed_id = feedId
          if (!current.ical_uid && ev.uid && current.matchedBy !== 'other source') update.ical_uid = ev.uid
          if (current.matchedBy === 'other source' && current.feed_id == null && feedId != null && !current.ical_uid && ev.uid) {
            update.ical_uid = ev.uid
            adopted++
          }

          // Cut-off descriptions from an older importer (only when the saved text is the
          // start of the feed's text — an admin edit never matches).
          sample(ev, current.matchedBy, current.description)
          const savedByOldCleanup = !current.snapshot && current.matchedBy !== 'other source' &&
            !!ev.legacyDescription && current.description === ev.legacyDescription && ev.description !== ev.legacyDescription
          if (savedByOldCleanup) {
            update.description = ev.description
            descriptionsFixed++
          } else if (ev.description && isTruncatedVersion(current.description, ev.description)) {
            update.description = ev.description
            descriptionsFixed++
          } else if (!descriptionMismatch && ev.description && current.description &&
                     current.description.length < ev.description.length * 0.6) {
            descriptionMismatch = { title, saved: current.description.slice(0, 160), feed: ev.description.slice(0, 160) }
          }

          // Changes the source made since last time, to fields nobody edited in Admin;
          // plus cancellation from any source that lists it.
          const fromSource = changesFromSource(current, { ...snapshot, cancelled: isCancelled })
          // Squarespace events linked before snapshots existed keep their old rule:
          // the schedule follows the source.
          if (!current.snapshot && isSquarespace && current.matchedBy !== 'other source') {
            if (current.date !== ev.dateStr) fromSource.date = ev.dateStr
            if ((current.time || '') !== (ev.timeStr || '')) fromSource.time = ev.timeStr
            if ((current.end_time || '') !== (ev.endTimeStr || '')) fromSource.end_time = ev.endTimeStr || null
          }
          // Saved earlier as "Canceled: X" → show the plain title with the Cancelled label.
          const savedCancel = readCancellation(current.title)
          if (savedCancel.cancelled && savedCancel.title === title) fromSource.title = title
          if (fromSource.cancelled_at && current.status === 'pending') {
            Object.assign(fromSource, { status: 'rejected', rejected_note: 'Cancelled by the organizer.' })
          }
          if (fromSource.cancelled_at) cancelled++
          const changedFields = Object.keys(fromSource).filter(k => k !== 'cancelled_at' && k !== 'status' && k !== 'rejected_note')
          Object.assign(update, fromSource)

          if (Object.keys(update).length > 0) {
            const { error: updateError } = await supabase.from('events').update(update).eq('id', current.id)
            if (updateError) console.error('Update failed for:', title, updateError.message)
            else if (changedFields.length > 0) updated++
          }
          const { snapshot: _prev, matchedBy: _by, ...row } = current
          matcher.record({ ...row, ...(update as object) } as typeof row, ev.uid, snapshot)
          skipped++
          continue
        }

        // Never seen, and already cancelled → nothing to list.
        if (isCancelled) { skipped++; continue }
        // A listing this source had rejected before: not saved again, no AI call.
        if (skip.has(title)) { skipped++; continue }

        // Auto-moderation — new administrative events are stored once as rejected,
        // and their uid is recorded so later syncs skip them above.
        if (shouldAutoReject(title)) {
          if (ev.uid) {
            await supabase.from('rejected_uids').upsert(
              [{ ical_uid: ev.uid, organization: displayName }],
              { onConflict: 'ical_uid', ignoreDuplicates: true }
            )
          }
          await supabase.from('events').insert([{
            title,
            date: ev.dateStr,
            time: ev.timeStr,
            end_time: ev.endTimeStr || null,
            location: place.location,
            address: place.address,
            organization: displayName,
            category: 'gov',
            tags: '',
            description: ev.description || '',
            website: ev.url || '',
            status: 'rejected',
            rejected_note: AUTO_REJECT_NOTE,
            ical_uid: ev.uid || null,
            town,
            feed_id: feedId,
          }])
          skipped++
          continue
        }

        // Aggregators: credit the real host; the feed's org is kept as listed_by.
        const host = isAggregator
          ? await resolveHost({ title, description: ev.description, ...place, organizer: ev.organizer, listedBy: displayName, sourceId, town })
          : null
        const organization = host || displayName

        const { categories, tags, kind } = await categorizeEvent({
          title,
          description: ev.description,
          organization,
          location: place.location || place.address,
          town,
        })

        // A venue named without a town (One Tam's "Hal Brown Park at Creekside"): look it up once.
        const lookedUp = await findVenueAddress(directory, place)
        if (lookedUp && !place.address) place.address = lookedUp
        const decision = decideNewEvent({
          trusted, title, time: ev.timeStr, address: place.address, location: place.location, lookedUp, town, directory,
          possibleDuplicateOf: matcher.likelyDuplicate({ title, date: ev.dateStr, time: ev.timeStr, ...place }),
        })
        const notSpecial = isNotSpecial(kind)

        const { data: inserted, error } = await supabase.from('events').insert([
          {
            title,
            date: ev.dateStr,
            time: ev.timeStr,
            end_time: ev.endTimeStr || null,
            location: place.location,
            address: place.address,
            organization,
            listed_by: host ? displayName : null,
            is_aggregator: isAggregator,
            extracted_organizer: host,
            category: categories,
            tags,
            description: ev.description || '',
            website: ev.url || '',
            image_url: ev.image || null,
            status: notSpecial ? 'rejected' : decision.status,
            review_reason: notSpecial ? null : decision.review_reason,
            rejected_note: notSpecial ? notSpecialNote(kind) : null,
            ical_uid: ev.uid || null,
            town: decision.town,
            feed_id: feedId,
          },
        ]).select('id').single()

        if (!error && inserted && notSpecial) {
          // Special public events only: stored once as rejected so later syncs match it.
          matcher.record({
            id: inserted.id, title, date: ev.dateStr, time: ev.timeStr || null, end_time: ev.endTimeStr || null,
            description: ev.description || null, status: 'rejected', cancelled_at: null, ical_uid: ev.uid || null,
            feed_id: feedId, status_before_removal: null,
          }, ev.uid, snapshot)
          skipped++
        } else if (!error && inserted) {
          imported++
          if (decision.status === 'approved') autoApproved++
          else if (decision.review_reason) held++
          results.push({ title, date: ev.dateStr, categories, tags })
          matcher.record({
            id: inserted.id, title, date: ev.dateStr, time: ev.timeStr || null, end_time: ev.endTimeStr || null,
            description: ev.description || null, status: decision.status, cancelled_at: null, ical_uid: ev.uid || null,
            feed_id: feedId, status_before_removal: null,
          }, ev.uid, snapshot)
        } else {
          console.error('Insert error for:', title, error)
        }
      } catch (err) {
        console.error('Error processing event:', ev.summary, err)
      }
    }

    await matcher.flush()

    const details = feedId != null
      ? await fillMissingDetails(feedId, town, detailsLimit)
      : { added: 0, notFound: 0, problem: null, remaining: 0 }

    // "Last verified": stamp every event this feed still lists (new or existing) with
    // the time we saw it in the organizer's calendar. Batched by source ID. If the
    // last_verified_at column hasn't been added yet, the update just fails quietly.
    {
      const uids = [...new Set(events.map((e: any) => e.uid).filter(Boolean))] as string[]
      for (let i = 0; i < uids.length; i += 200) {
        await supabase.from('events').update({ last_verified_at: now }).in('ical_uid', uids.slice(i, i + 200))
      }
    }

    // Removed by source: upcoming events from this feed that are no longer in it.
    // They're hidden (unpublished) and listed in the Moderation Queue for review.
    // Safeguards: needs a non-empty feed; only dates the feed still covers;
    // and a feed that suddenly drops most of its events is treated as broken.
    let hidden = 0
    const feedUids = new Set(events.map((e: any) => e.uid).filter(Boolean))
    if (feedId != null && feedUids.size > 0) {
      const lastFeedDate = events.reduce((max: string, e: any) => (e.dateStr > max ? e.dateStr : max), '')
      const { data: linked } = await supabase
        .from('events')
        .select('id, ical_uid, status')
        .eq('feed_id', feedId)
        .in('status', ['approved', 'pending'])
        .eq('keep_despite_source', false)
        .not('ical_uid', 'is', null)
        .gte('date', todayPT())
        .lte('date', lastFeedDate)
      const missing = (linked || []).filter((e: any) => !feedUids.has(e.ical_uid))
      const looksBroken = missing.length >= 5 && missing.length > (linked || []).length / 2
      if (looksBroken) {
        console.warn(`Feed ${feedId} (${organization}) dropped ${missing.length} of ${(linked || []).length} events — not hiding any; feed may be broken.`)
      } else {
        for (const e of missing) {
          const { error: hideError } = await supabase
            .from('events')
            .update({ status: 'unpublished', status_before_removal: e.status, removed_from_source_at: now })
            .eq('id', e.id)
          if (!hideError) hidden++
        }
      }
    }

    await supabase
      .from('organizations')
      .upsert([{ name: organization, town }], {
        onConflict: 'name',
        ignoreDuplicates: true,
      })

    await markSourceChecked(sourceId, { newEvents: imported })

    return respond({
      success: true,
      imported,
      skipped,
      updated,
      cancelled,
      autoApproved,
      held,
      total: events.length,
      results,
      source: fromFile ? 'file' : isSquarespace ? 'squarespace' : 'ical',
      feedUrl: sourceUrl,
      feedId,
      town,
      hidden,
      restored,
      adopted,
      emptyFeed,
      descriptionsFixed,
      descriptionsAdded: details.added,
      descriptionsNotFound: details.notFound,
      descriptionProblem: details.problem,
      descriptionsRemaining: details.remaining,
      descriptionMismatch,
      descriptionSamples,
    })
  } catch (error) {
    console.error('Import error:', error)
    return respond({ error: 'Import failed' }, { status: 500 })
  }
}
