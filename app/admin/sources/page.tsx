'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../supabase'
import { AdminHeader } from '../../components/Header'
import { AddSourcePanel } from '../../components/admin/SourceFinder'

// Admin → Sources: one list of every event source for a town. Used occasionally
// (day-to-day approving stays in the Moderation Queue), with its buttons:
//   Trusted        new events go straight onto the calendar unless a check holds
//                  them (meeting-like, address in another town, possible duplicate,
//                  no time — app/lib/approval.ts)
//   Check now · Pause · Remove
// Sources are checked automatically (app/lib/autoChecks.ts, every 15 minutes, each source
// once a day); the header shows the last run and this month's AI spending.
// Add source: find the best way to read an org (feed, WordPress, Squarespace,
// page data, or AI), shown before anything is added (components/admin/SourceFinder).
// The old Import tabs still work and do the same things.

const METHOD_LABEL: Record<string, string> = {
  ical: 'Calendar feed',
  tribe: 'WordPress events',
  squarespace: 'Squarespace',
  jsonld: 'Event data on the page',
  revize: 'Revize calendar',
  bibliocommons: 'Library calendar (BiblioCommons)',
  ai_page: 'Reads page (AI)',
  email: 'Email',
  manual_annual: 'Added by hand once a year',
}

type SourceRow = {
  id: number
  organization: string
  method: string
  urls: string[]
  status: string
  trusted: boolean
  is_aggregator: boolean
  check_every_days: number
  quiet: boolean
  last_checked_at: string | null
  last_error: string | null
  note: string | null
  legacy_feed_id: number | null
  upcoming: { approved: number; pending: number }
}

function when(iso: string | null): string {
  if (!iso) return 'never'
  return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const btn = { background: 'white', color: '#374151', border: '1.5px solid #d1d5db', padding: '5px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' } as const

export default function SourcesPage() {
  const router = useRouter()
  const [selectedTown, setSelectedTown] = useState('Mill Valley')
  const [myTowns, setMyTowns] = useState<string[]>([])
  const [rows, setRows] = useState<SourceRow[]>([])
  const [totals, setTotals] = useState({ sources: 0, upcoming: 0 })
  const [checks, setChecks] = useState<Checks | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState(false)

  useEffect(() => { checkSession() }, [])
  useEffect(() => { load() }, [selectedTown])

  async function checkSession() {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.user?.email) { router.push('/admin'); return }
    const { data: adminData } = await supabase.from('admins').select('role, towns').eq('email', session.user.email).single()
    if (!adminData) { router.push('/admin'); return }
    if (adminData.role === 'super_admin') {
      const { data: townData } = await supabase.from('towns').select('name').order('name')
      setMyTowns((townData || []).map((t: { name: string }) => t.name))
    } else {
      if (adminData.towns?.length) setSelectedTown(adminData.towns[0])
      setMyTowns(adminData.towns || [])
    }
  }

  async function post(path: string, body: object) {
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({ error: 'Unexpected server response' }))
    if (!res.ok && !data.error) data.error = `Request failed (${res.status})`
    return data
  }

  async function load() {
    setLoading(true)
    setError('')
    const data = await post('/api/admin/sources/list', { town: selectedTown })
    if (data.error) setError(data.error)
    else { setRows(data.sources || []); setTotals(data.totals); setChecks(data.checks || null) }
    setLoading(false)
  }

  // Server first (Supabase write), then the list is reloaded from the server.
  async function act(r: SourceRow, action: string) {
    if (action === 'remove') {
      const what = r.legacy_feed_id != null
        ? `This disconnects the feed and deletes its events, except any another source also lists.`
        : `Townstir stops reading its pages. The organization and its events stay.`
      if (!confirm(`Remove "${r.organization}"?\n\n${what}`)) return
    }

    setBusyId(r.id)
    setNotice('')
    setError('')
    const data = await post('/api/admin/sources/action', { id: r.id, action })
    if (data.error) {
      setError(`${r.organization}: ${data.error}`)
    } else {
      setNotice(describe(r, action, data))
      await load()
    }
    setBusyId(null)
  }

  return (
    <div style={{ minHeight: '100vh', background: '#f9fafb' }}>
      <AdminHeader
        rightSlot={
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {myTowns.length > 1 && (
              <select value={selectedTown} onChange={e => setSelectedTown(e.target.value)}
                style={{ background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.25)', color: 'rgba(255,255,255,0.9)', borderRadius: '6px', padding: '5px 10px', fontSize: '13px', cursor: 'pointer', outline: 'none' }}>
                {myTowns.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
            <button onClick={() => router.push('/admin/import')}
              style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
              Import
            </button>
            <button onClick={() => router.push('/admin')}
              style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
              ← Moderation Queue
            </button>
          </div>
        }
      />

      <div style={{ maxWidth: '820px', margin: '0 auto', padding: '40px 24px 80px' }}>
        <h1 style={{ fontFamily: 'var(--font-serif), Georgia, serif', fontSize: '28px', fontWeight: 900, color: '#1f2937', margin: '0 0 6px' }}>
          Sources · {selectedTown}
        </h1>
        <p style={{ fontSize: '14px', color: '#6b7280', margin: '0 0 6px' }}>
          {totals.sources} sources · {totals.upcoming} upcoming approved events
        </p>
        {checks && <ChecksLine checks={checks} />}
        {!adding && (
          <button onClick={() => setAdding(true)}
            style={{ ...btn, background: '#1a3d2b', color: 'white', border: 'none', padding: '7px 16px', fontSize: '13px', margin: '6px 0 14px' }}>
            + Add source
          </button>
        )}
        {adding && <AddSourcePanel town={selectedTown} onAdded={load} onClose={() => setAdding(false)} />}
        <p style={{ fontSize: '12px', color: '#9ca3af', margin: '0 0 20px' }}>
          Trusted sources&apos; new events go straight onto the calendar, unless they look like a meeting, are in another town, might be a duplicate, or have no time — those wait in the Moderation Queue with the reason.
        </p>

        {notice && <div style={{ background: '#f0fdf4', border: '1.5px solid #bbf7d0', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#166534' }}>{notice}</div>}
        {error && <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#dc2626' }}>{error}</div>}
        {loading && rows.length === 0 && <div style={{ fontSize: '13px', color: '#9ca3af' }}>Loading…</div>}
        {!loading && !error && rows.length === 0 && <div style={{ fontSize: '13px', color: '#9ca3af' }}>No sources for {selectedTown} yet.</div>}

        <div style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '10px', overflow: 'hidden' }}>
          {rows.map((r, i) => {
            const busy = busyId === r.id
            const paused = r.status === 'paused'
            const canCheck = r.method !== 'email'
            const canRemove = r.method !== 'email'
            return (
              <div key={r.id} style={{ padding: '14px 16px', borderTop: i === 0 ? 'none' : '1px solid #f3f4f6', background: paused ? '#f9fafb' : 'white', opacity: busy ? 0.6 : 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0, flex: '1 1 320px' }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, fontSize: '14px', color: '#1f2937' }}>{r.organization}</span>
                      {paused && <span style={{ fontSize: '11px', color: '#6b7280' }}>paused</span>}
                      {r.is_aggregator && <span style={{ fontSize: '11px', color: '#854F0B' }}>aggregator</span>}
                    </div>
                    <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '2px' }}>
                      {METHOD_LABEL[r.method] || r.method}
                      {' · '}{r.upcoming.approved} upcoming{r.upcoming.pending ? ` (+${r.upcoming.pending} pending)` : ''}
                      {' · '}checked {when(r.last_checked_at)}
                      {r.check_every_days > 1 && <> · every {r.check_every_days} days{r.quiet ? ' (no changes in 2 weeks)' : ''}</>}
                    </div>
                    {r.last_error && <div style={{ fontSize: '12px', color: '#dc2626', marginTop: '2px' }}>{r.last_error}</div>}
                    {r.note && !r.last_error && <div style={{ fontSize: '12px', color: '#166534', marginTop: '2px' }}>{r.note}</div>}
                    {r.urls.length > 0 && (
                      <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px', wordBreak: 'break-all' }}>
                        {r.urls[0]}{r.urls.length > 1 ? ` (+${r.urls.length - 1} more page${r.urls.length > 2 ? 's' : ''})` : ''}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <label title="New events go straight onto the calendar unless a check holds them"
                      style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600, color: r.trusted ? '#166534' : '#6b7280', cursor: busy ? 'default' : 'pointer', marginRight: '4px' }}>
                      <input type="checkbox" checked={r.trusted} disabled={busy}
                        onChange={() => act(r, r.trusted ? 'untrust' : 'trust')}
                        style={{ width: '16px', height: '16px', cursor: 'pointer' }} />
                      Trusted
                    </label>
                    {canCheck && <button style={btn} disabled={busy} onClick={() => act(r, 'check')}>{busy ? 'Working…' : 'Check now'}</button>}
                    <button style={btn} disabled={busy} onClick={() => act(r, paused ? 'resume' : 'pause')}>{paused ? 'Resume' : 'Pause'}</button>
                    {canRemove && <button style={{ ...btn, color: '#dc2626', borderColor: '#fecaca' }} disabled={busy} onClick={() => act(r, 'remove')}>Remove</button>}
                  </div>
                </div>

              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

type Checks = {
  ai: { spent: number; inFlight: number; cap: number } | null
  lastRunAt: string | null
  lastRunProblems: string[]
}

// "Automatic checks: last run 12 min ago · AI this month $1.20 of $10"
function ChecksLine({ checks }: { checks: Checks }) {
  const minutes = checks.lastRunAt ? Math.round((Date.now() - new Date(checks.lastRunAt).getTime()) / 60000) : null
  // Runs every 15 minutes: over an hour without one means the scheduler stopped.
  const stale = minutes == null || minutes > 60
  const ago = minutes == null ? 'never run' : minutes < 1 ? 'last run just now' : minutes < 120 ? `last run ${minutes} min ago` : `last run ${when(checks.lastRunAt)}`
  const ai = checks.ai
  const used = ai && ai.cap > 0 ? (ai.spent + ai.inFlight) / ai.cap : 0
  const aiColor = used >= 1 ? '#dc2626' : used >= 0.8 ? '#b45309' : '#6b7280'
  return (
    <div style={{ fontSize: '13px', margin: '0 0 6px' }}>
      <span style={{ color: stale ? '#dc2626' : '#6b7280' }}>Automatic checks: {ago}</span>
      {ai && (
        <span style={{ color: aiColor }}>
          {' · '}AI this month ${ai.spent.toFixed(2)} of ${ai.cap}
          {ai.inFlight >= 0.01 ? ` (+$${ai.inFlight.toFixed(2)} waiting)` : ''}
          {used >= 1 ? ' — limit reached, AI page reads paused until the 1st' : used >= 0.8 ? ' — aggregators paused' : ''}
        </span>
      )}
      {checks.lastRunProblems.length > 0 && (
        <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '2px' }}>Last run: {checks.lastRunProblems.join(' · ')}</div>
      )}
    </div>
  )
}

function describe(r: SourceRow, action: string, d: any): string {
  switch (action) {
    case 'trust': return `${r.organization} is trusted: new events will go straight onto the calendar unless a check holds them.`
    case 'untrust': return `${r.organization} is no longer trusted: new events will wait in the Moderation Queue.`
    case 'pause': return `${r.organization} is paused.`
    case 'resume': return `${r.organization} is active again.`
    case 'remove': return `Removed ${r.organization}.${d.eventsDeleted ? ` Deleted ${d.eventsDeleted} events.` : ''}${d.eventsKept ? ` Kept ${d.eventsKept} that another source also lists.` : ''}`
    case 'check': {
      const parts = [
        d.found != null ? `${d.found} upcoming found` : '',
        `${d.imported || 0} new`,
        d.found != null && d.skipped ? `${d.skipped} already on Townstir` : '',
        d.autoApproved ? `${d.autoApproved} approved automatically` : '',
        d.held ? `${d.held} held for review` : '',
        d.updated ? `${d.updated} updated` : '',
        d.cancelled ? `${d.cancelled} cancelled` : '',
        d.descriptionsFixed ? `${d.descriptionsFixed} descriptions cleaned up` : '',
        d.descriptionsAdded ? `${d.descriptionsAdded} descriptions added` : '',
      ].filter(Boolean)
      const errs = (d.errors || []).length ? ` Notes: ${(d.errors as string[]).slice(0, 2).join(' · ')}` : ''
      return `Checked ${r.organization}: ${parts.join(' · ')}.${errs}`
    }
  }
  return 'Done.'
}
