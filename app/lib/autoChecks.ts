import Anthropic from '@anthropic-ai/sdk'
import { resetVenueLookups } from './venueLookup'
import { fillMissingTimes, type TimesResult } from './eventTimes'
import { loadSkipTitles } from './skipTitles'
import { supabaseAdmin as supabase } from './supabaseAdmin'
import { todayPT } from './dates'
import { markSourceChecked, STRUCTURED_METHODS } from './eventMatch'
import { syncFeed, findSourceOrg, aiSourcePages } from './sourceActions'
import { readPage, pageSections, selectForExtraction, loadPageState, savePageState } from './pageReader'
import { buildExtractionPrompt, parseEventsJson, saveExtractedEvents, cutOffNote, EXTRACT_MODEL, EXTRACT_MAX_TOKENS } from './extractPage'
import { aiBudget, estimateCostUsd, logAiUsage, type AiBudget } from './aiUsage'
import { importStructured, redetectAiSource, type RedetectOutcome } from './sourceAdd'

// Automatic source checks (part 3 of project doc "Plan — one Sources page").
//
// Supabase's scheduler (pg_cron + pg_net) calls /api/check-sources every 15 minutes.
// Each run:
//   1. saves the results of AI batches that have finished (events → Moderation Queue);
//   2. once a day, deletes past events (moved here from the old daily Vercel job);
//   3. checks the sources that are due — each once every `check_every_days` (daily;
//      Patch weekly), only in active towns, not paused:
//        feeds (iCal, Squarespace): imported as before, a few missing descriptions filled;
//        AI pages: downloaded and split into sections; unchanged → done, free;
//        changed → only the changed, event-like sections go into one Batch API
//        request (half price), saved by a later run;
//        WordPress events / event data on the page: read directly, no AI;
//   4. once a month per AI source, looks for a free way to read it and switches
//      automatically when one lists the same events (sourceAdd.ts redetectAiSource);
//   5. stops AI page reads at the monthly cap (app_settings.ai_monthly_cap_usd):
//      aggregators pause at 80%, everything at 100%; feeds keep syncing.
// Server-only; the route checks CRON_SECRET.

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 })

const CLAIM_SIZE = 2                    // sources claimed at a time
const STOP_CLAIMING_MS = 150_000        // leave time for the last source, re-checks and the batch submit
const STOP_REDETECT_MS = 100_000
const TIMES_PER_RUN = 8           // ~770 events a day at most; each checked once
const REDETECT_EVERY_DAYS = 30
const DETAILS_PER_FEED = 6              // missing descriptions filled per feed per check

export type RunSummary = {
  at: string
  collected: { batches: number; pages: number; imported: number; failed: number }
  cleanup: number | null                // past events deleted (first run of the day), null = not this run
  checked: { feeds: number; aiPages: number; unchanged: number; sentToAi: number; problems: string[] }
  aiCap: 'ok' | 'aggregators paused' | 'paused' | 'unknown'
  batch: { id: string; requests: number; estCost: number } | null
  spentThisMonth: number | null
  cap: number | null
  stoppedEarly: boolean
  redetected: RedetectOutcome[]
  times?: TimesResult                   // missing times filled from event pages this run
}

type ClaimedSource = {
  id: number
  town: string
  organization: string
  method: string
  urls: string[]
  is_aggregator: boolean
  legacy_feed_id: number | null
}

type PendingRequest = {
  customId: string
  sourceId: number
  url: string
  commitHashes: string[]
  via: 'direct' | 'browserless'
  partial: boolean
  estCost: number
  prompt: string
}

export async function runChecks(deadline: number): Promise<RunSummary> {
  resetVenueLookups()   // new venues looked up with Google: a few per run (venueLookup.ts)
  const summary: RunSummary = {
    at: new Date().toISOString(),
    collected: { batches: 0, pages: 0, imported: 0, failed: 0 },
    cleanup: null,
    checked: { feeds: 0, aiPages: 0, unchanged: 0, sentToAi: 0, problems: [] },
    aiCap: 'unknown',
    batch: null,
    spentThisMonth: null,
    cap: null,
    stoppedEarly: false,
    redetected: [],
  }

  // 1. Finished batches first, so their cost counts before new requests are sent.
  summary.collected = await collectBatches(deadline - STOP_CLAIMING_MS)

  // 2. Daily cleanup.
  summary.cleanup = await dailyCleanup()

  // 3. Due sources.
  const budget = await aiBudget()
  const aiMode = capMode(budget)
  summary.aiCap = budget == null ? 'unknown' : aiMode === 'all' ? 'ok' : aiMode === 'no_aggregators' ? 'aggregators paused' : 'paused'
  const left = { usd: budget?.left ?? 0 }
  const pending: PendingRequest[] = []

  while (Date.now() < deadline - STOP_CLAIMING_MS) {
    const { data: claimed, error } = await supabase.rpc('claim_due_sources', { max_count: CLAIM_SIZE, ai_mode: aiMode })
    if (error) {
      summary.checked.problems.push(`Couldn't load due sources: ${error.message}`)
      break
    }
    if (!claimed?.length) break
    for (const source of claimed as ClaimedSource[]) {
      try {
        if (source.method === 'ai_page') {
          await checkAiSource(source, left, pending, summary)
        } else if (STRUCTURED_METHODS.includes(source.method)) {
          const r = await importStructured(source)
          if (r.error) summary.checked.problems.push(`${source.organization}: ${r.error}`)
          summary.checked.feeds++
        } else {
          await checkFeed(source, aiMode === 'none' ? 0 : DETAILS_PER_FEED)
          summary.checked.feeds++
        }
      } catch (err) {
        console.error('Check failed:', source.organization, err)
        await markSourceChecked(source.id, { newEvents: 0, error: 'The automatic check failed unexpectedly — try Check now.' })
        summary.checked.problems.push(`${source.organization}: unexpected error`)
      }
    }
  }
  summary.stoppedEarly = Date.now() >= deadline - STOP_CLAIMING_MS

  // Monthly: can an AI-read source be read for free now?
  summary.redetected = await redetectDue(deadline - STOP_REDETECT_MS)

  // Missing times: a few events per run from their own pages (free first; AI within the cap).
  // Skipped at the AI cap (pages would be read again every run for nothing).
  if (Date.now() < deadline - STOP_REDETECT_MS && aiMode !== 'none') {
    // At most 5¢ a run, and never past the cap (left already counts this run's batch).
    const maxAiUsd = Math.min(0.05, Math.max(0, left.usd))
    summary.times = await fillMissingTimes({ limit: TIMES_PER_RUN, maxAiUsd, deadline: deadline - STOP_REDETECT_MS + 60_000 })
  }

  // 4. One batch for every changed page found this run.
  if (pending.length) summary.batch = await submitBatch(pending, summary)

  const after = await aiBudget()
  summary.spentThisMonth = after ? Number(after.spent.toFixed(2)) : null
  summary.cap = after?.cap ?? null
  await supabase.from('app_settings').upsert({ key: 'checks_last_run', value: summary })
  return summary
}

/** all: every source; no_aggregators: 80% of the cap used; none: cap reached (feeds only). */
function capMode(budget: AiBudget | null): 'all' | 'no_aggregators' | 'none' {
  if (!budget) return 'none'   // spending can't be checked (migration not run): no AI page reads
  if (budget.left <= 0) return 'none'
  if (budget.spent + budget.inFlight >= budget.cap * 0.8) return 'no_aggregators'
  return 'all'
}

// ── Feeds ────────────────────────────────────────────────────────────────────

async function checkFeed(source: ClaimedSource, detailsLimit: number) {
  if (source.legacy_feed_id == null) {
    await markSourceChecked(source.id, { newEvents: 0, error: 'No connected feed for this source.' })
    return
  }
  const { data: feed } = await supabase
    .from('ical_feeds')
    .select('id, organization, url, town, active')
    .eq('id', source.legacy_feed_id)
    .maybeSingle()
  if (!feed) {
    await markSourceChecked(source.id, { newEvents: 0, error: 'Its feed is no longer connected.' })
    return
  }
  if (!feed.active) {
    // Paused on the old Connected feeds tab: count it as checked, import nothing.
    await markSourceChecked(source.id, { newEvents: 0 })
    return
  }
  const result = await syncFeed(feed, source.town, detailsLimit)
  // A successful import marks the source checked itself (importFeed).
  if (result.status !== 200) {
    await markSourceChecked(source.id, { newEvents: 0, error: result.body?.error || `Feed import failed (${result.status})` })
  }
}

// ── AI pages ─────────────────────────────────────────────────────────────────

async function checkAiSource(source: ClaimedSource, left: { usd: number }, pending: PendingRequest[], summary: RunSummary) {
  const org = await findSourceOrg(source.organization)
  const pages = aiSourcePages(org, source.urls)
  if (!pages.length) {
    await markSourceChecked(source.id, { newEvents: 0, error: 'This source has no pages to read.' })
    return
  }

  // Pages still waiting for an earlier batch aren't read again until it's saved.
  const { data: waiting } = await supabase
    .from('ai_batch_items')
    .select('url')
    .eq('source_id', source.id)
    .in('status', ['waiting', 'saving'])
  const inFlight = new Set((waiting || []).map(w => w.url))

  const problems: string[] = []
  let read = 0
  let capped = false
  // Listings this source had rejected before are never sent to the AI again.
  const skip = await loadSkipTitles(source.id)

  for (const [index, url] of pages.entries()) {
    if (inFlight.has(url)) { read++; continue }
    const last = await loadPageState(source.id, url)
    // A page that needed a real browser last time goes straight there.
    const page = await readPage(url, { preferBrowser: last.via === 'browserless' })
    if (!page.ok) { problems.push(page.problem); continue }
    read++
    summary.checked.aiPages++

    const sections = pageSections(page.html)
    const previous = last.hashes
    const selection = selectForExtraction(sections, previous, { skipKeys: skip.keys })

    if (selection.mode === 'none') {
      await savePageState({ sourceId: source.id, url, hashes: selection.commitHashes, via: page.via, changed: false })
      summary.checked.unchanged++
      continue
    }

    const prompt = buildExtractionPrompt({
      websiteUrl: url,
      organization: source.organization,
      isAggregator: source.is_aggregator,
      town: source.town,
      pageText: selection.text,
      images: selection.images,
      partial: selection.mode === 'changed',
    })
    const estCost = estimateCostUsd(EXTRACT_MODEL, prompt.length, EXTRACT_MAX_TOKENS, true)
    if (estCost > left.usd) { capped = true; continue }   // left unread: seen as changed again next time
    left.usd -= estCost

    pending.push({
      customId: `s${source.id}-p${index}`,
      sourceId: source.id,
      url,
      commitHashes: selection.commitHashes,
      via: page.via,
      partial: selection.mode === 'changed',
      estCost,
      prompt,
    })
    summary.checked.sentToAi++
  }

  const error = read === 0
    ? (problems[0] || 'No page could be read')
    : capped ? 'Monthly AI limit reached — changed pages will be read next month.' : null
  if (problems.length) summary.checked.problems.push(`${source.organization}: ${problems[0]}`)
  await markSourceChecked(source.id, { newEvents: 0, error })
}

async function submitBatch(pending: PendingRequest[], summary: RunSummary): Promise<RunSummary['batch']> {
  // Rows first, so every result can be matched to its page when it comes back.
  const { data: row, error } = await supabase
    .from('ai_batches')
    .insert({ status: 'sending', request_count: pending.length })
    .select('id')
    .single()
  if (error || !row) {
    summary.checked.problems.push(`Couldn't record the AI batch: ${error?.message}`)
    return null
  }
  const { error: itemsError } = await supabase.from('ai_batch_items').insert(pending.map(p => ({
    batch_id: row.id,
    custom_id: p.customId,
    source_id: p.sourceId,
    url: p.url,
    commit_hashes: p.commitHashes,
    fetched_via: p.via,
    partial: p.partial,
    est_cost_usd: Number(p.estCost.toFixed(5)),
    status: 'waiting',
  })))
  if (itemsError) {
    await supabase.from('ai_batches').delete().eq('id', row.id)
    summary.checked.problems.push(`Couldn't record the AI batch: ${itemsError.message}`)
    return null
  }

  try {
    const batch = await anthropic.messages.batches.create({
      requests: pending.map(p => ({
        custom_id: p.customId,
        params: { model: EXTRACT_MODEL, max_tokens: EXTRACT_MAX_TOKENS, messages: [{ role: 'user' as const, content: p.prompt }] },
      })),
    })
    await supabase.from('ai_batches').update({ anthropic_id: batch.id, status: 'submitted' }).eq('id', row.id)
    return { id: batch.id, requests: pending.length, estCost: Number(pending.reduce((n, p) => n + p.estCost, 0).toFixed(3)) }
  } catch (err) {
    // Nothing was sent: drop the rows. The pages' saved hashes are unchanged, so
    // the next check sees the same change and tries again.
    await supabase.from('ai_batches').delete().eq('id', row.id)
    const message = err instanceof Error ? err.message : String(err)
    console.error('Batch submit failed:', message)
    summary.checked.problems.push(`Couldn't send pages to the AI: ${message.slice(0, 200)}`)
    for (const sourceId of new Set(pending.map(p => p.sourceId))) {
      await supabase.from('sources').update({ last_error: 'Couldn’t send the changed page to the AI — will retry on the next check.' }).eq('id', sourceId)
    }
    return null
  }
}

// ── Monthly free-option re-check ─────────────────────────────────────────────

async function redetectDue(stopAt: number): Promise<RedetectOutcome[]> {
  const out: RedetectOutcome[] = []
  const { data: towns } = await supabase.from('towns').select('name').eq('active', true)
  const active = (towns || []).map(t => t.name)
  if (!active.length) return out
  const before = new Date(Date.now() - REDETECT_EVERY_DAYS * 86400_000).toISOString()
  while (Date.now() < stopAt) {
    const { data: due, error } = await supabase
      .from('sources')
      .select('id, town, organization, urls, is_aggregator')
      .eq('method', 'ai_page')
      .in('status', ['active', 'seasonal'])
      .in('town', active)
      .or(`last_detected_at.is.null,last_detected_at.lt."${before}"`)
      .order('id')
      .limit(1)
    if (error || !due?.length) break
    const s = due[0]
    try {
      const org = await findSourceOrg(s.organization)
      out.push(await withTimeout(
        redetectAiSource({ id: s.id, town: s.town, organization: s.organization, is_aggregator: s.is_aggregator, pages: aiSourcePages(org, s.urls) }),
        45_000,
        { organization: s.organization },
      ))
    } catch (err) {
      console.error('Re-detect failed:', s.organization, err)
    }
    // Marked even if it failed, so one broken site can't block the others.
    await supabase.from('sources').update({ last_detected_at: new Date().toISOString() }).eq('id', s.id)
  }
  return out
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>(resolve => setTimeout(() => resolve(fallback), ms))])
}

// ── Collecting batch results ─────────────────────────────────────────────────

const STALE_SAVING_MS = 15 * 60_000

async function collectBatches(stopAt: number): Promise<RunSummary['collected']> {
  const out = { batches: 0, pages: 0, imported: 0, failed: 0 }

  // A batch row left at 'sending' (the run stopped before Anthropic answered) is
  // dropped after an hour; its pages are read again on their next check.
  await supabase.from('ai_batches').delete().eq('status', 'sending').lt('created_at', new Date(Date.now() - 3600_000).toISOString())

  const { data: batches } = await supabase
    .from('ai_batches')
    .select('id, anthropic_id, status')
    .in('status', ['submitted', 'ended'])
    .order('id')
  for (const b of batches || []) {
    if (Date.now() > stopAt) break
    if (!b.anthropic_id) continue

    if (b.status === 'submitted') {
      try {
        const info = await anthropic.messages.batches.retrieve(b.anthropic_id)
        if (info.processing_status !== 'ended') continue
      } catch (err) {
        console.error('Batch status check failed:', b.anthropic_id, err)
        continue
      }
      await supabase.from('ai_batches').update({ status: 'ended', ended_at: new Date().toISOString() }).eq('id', b.id)
    }

    const staleBefore = new Date(Date.now() - STALE_SAVING_MS).toISOString()
    const { data: items } = await supabase
      .from('ai_batch_items')
      .select('id, custom_id, source_id, url, commit_hashes, fetched_via, partial, status, claimed_at')
      .eq('batch_id', b.id)
      .or(`status.eq.waiting,and(status.eq.saving,claimed_at.lt."${staleBefore}")`)
    if (!items?.length) {
      await supabase.from('ai_batches').update({ status: 'done' }).eq('id', b.id)
      continue
    }
    out.batches++
    const byCustomId = new Map(items.map(i => [i.custom_id, i]))

    let finishedAll = true
    try {
      const results = await anthropic.messages.batches.results(b.anthropic_id)
      for await (const r of results) {
        const item = byCustomId.get(r.custom_id)
        if (!item) continue
        if (Date.now() > stopAt) { finishedAll = false; break }
        // Claim it, so an overlapping run can't save the same page twice.
        const { data: claimed } = await supabase
          .from('ai_batch_items')
          .update({ status: 'saving', claimed_at: new Date().toISOString() })
          .eq('id', item.id)
          .eq('status', item.status)
          .select('id')
        if (!claimed?.length) continue
        const outcome = await saveBatchResult(item, r)
        out.pages++
        if (outcome.ok) out.imported += outcome.imported
        else out.failed++
        byCustomId.delete(r.custom_id)
      }
    } catch (err) {
      console.error('Reading batch results failed:', b.anthropic_id, err)
      continue
    }
    // Items Anthropic returned no result for can't be saved: let their pages be read again.
    if (finishedAll && byCustomId.size) {
      await supabase.from('ai_batch_items').update({ status: 'failed', result: { error: 'no result returned' } })
        .in('id', [...byCustomId.values()].map(i => i.id))
    }
    if (finishedAll) await supabase.from('ai_batches').update({ status: 'done' }).eq('id', b.id)
  }
  return out
}

type BatchItem = { id: number; source_id: number; url: string; commit_hashes: string[]; fetched_via: 'direct' | 'browserless'; partial: boolean }

async function saveBatchResult(item: BatchItem, r: Anthropic.Messages.MessageBatchIndividualResponse): Promise<{ ok: true; imported: number } | { ok: false }> {
  const fail = async (error: string, sourceError: string) => {
    await supabase.from('ai_batch_items').update({ status: 'failed', result: { error } }).eq('id', item.id)
    await supabase.from('sources').update({ last_error: sourceError }).eq('id', item.source_id)
    return { ok: false as const }
  }

  const { data: source } = await supabase
    .from('sources')
    .select('id, town, organization, is_aggregator')
    .eq('id', item.source_id)
    .maybeSingle()
  if (!source) {
    await supabase.from('ai_batch_items').update({ status: 'failed', result: { error: 'source removed' } }).eq('id', item.id)
    return { ok: false }
  }

  if (r.result.type !== 'succeeded') {
    // errored / expired / canceled: the page's hashes aren't updated, so the next check retries it.
    const why = r.result.type === 'errored' ? (r.result.error?.error?.message || 'AI error') : r.result.type
    return fail(why, `The AI read of a changed page failed (${why}) — it will be read again on the next check.`)
  }

  const message = r.result.message
  await logAiUsage({ purpose: 'extract', model: message.model || EXTRACT_MODEL, usage: message.usage, batch: true, sourceId: source.id })

  const raw = message.content[0]?.type === 'text' ? message.content[0].text : ''
  const parsed = parseEventsJson(raw)
  if (!parsed) return fail('unparseable AI reply', 'The AI couldn’t read the changed page into events — it will try again on the next check.')
  if (message.stop_reason === 'max_tokens' || parsed.truncated) parsed.errors.push(cutOffNote(parsed.events.length))

  const saved = parsed.events.length
    ? await saveExtractedEvents({
      events: parsed.events,
      websiteUrl: item.url,
      organization: source.organization,
      isAggregator: source.is_aggregator,
      town: source.town,
      sourceId: source.id,
    })
    : { imported: 0, skipped: 0, updated: 0, results: [] }

  await savePageState({ sourceId: source.id, url: item.url, hashes: item.commit_hashes, via: item.fetched_via, changed: true })
  await supabase.from('ai_batch_items').update({
    status: 'saved',
    result: { found: parsed.events.length, imported: saved.imported, updated: saved.updated, skipped: saved.skipped, notes: parsed.errors.slice(0, 3) },
  }).eq('id', item.id)

  const now = new Date().toISOString()
  if (saved.imported > 0) await supabase.from('sources').update({ last_new_event_at: now }).eq('id', source.id)
  // The old Saved Sources tab's "Last read" badge.
  await supabase.from('organizations').update({ last_extracted_at: now }).ilike('name', escapeLike(source.organization))
  return { ok: true, imported: saved.imported }
}

// ── Daily cleanup ────────────────────────────────────────────────────────────

/** Deletes past events once a day (first run after midnight Pacific). */
// Past events (Dec 17, 2026): approved events stay KEEP_PAST_DAYS after their date, so
// their pages (found on Google, shared, linked) say "This event has passed" and list
// what's coming up from the same organization instead of disappearing. Everything
// else that's past (pending, rejected, hidden) is deleted the day after, as before.
const KEEP_PAST_DAYS = 120

async function dailyCleanup(): Promise<number | null> {
  const today = todayPT()
  const { data } = await supabase.from('app_settings').select('value').eq('key', 'checks_cleanup_day').maybeSingle()
  if (data?.value === today) return null
  const keepFrom = new Date(Date.now() - KEEP_PAST_DAYS * 86400_000).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const [notApproved, old] = await Promise.all([
    supabase.from('events').delete({ count: 'exact' }).lt('date', today).neq('status', 'approved'),
    supabase.from('events').delete({ count: 'exact' }).lt('date', keepFrom),
  ])
  const error = notApproved.error || old.error
  const count = (notApproved.count ?? 0) + (old.count ?? 0)
  if (error) {
    console.error('Past-event cleanup failed:', error.message)
    return null
  }
  await supabase.from('app_settings').upsert({ key: 'checks_cleanup_day', value: today })
  return count ?? 0
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`)
}
