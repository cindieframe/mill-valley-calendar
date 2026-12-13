'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../supabase'
import { AdminHeader } from '../../components/Header'

// Admin → Sources: one list of every event source for a town, with its buttons:
//   Trusted        new events go straight onto the calendar unless a check holds
//                  them (meeting-like, address in another town, possible duplicate,
//                  no time — app/lib/approval.ts)
//   Approve N pending   for events that arrived before the source was trusted
//   Check now · Pause · Remove
// Automatic checks and Add source come in parts 3–4 (project doc "Plan — one Sources page").
// The old Import tabs still work and do the same things.

const METHOD_LABEL: Record<string, string> = {
  ical: 'Calendar feed',
  tribe: 'WordPress events',
  squarespace: 'Squarespace',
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
  last_checked_at: string | null
  last_error: string | null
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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [notice, setNotice] = useState('')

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
    else { setRows(data.sources || []); setTotals(data.totals) }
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
    if (action === 'approve_pending' && !confirm(`Approve ${r.organization}'s ${r.upcoming.pending} pending events that pass the checks?\n\nEvents held for a reason (meeting-like, another town, possible duplicate, no time) stay in the Moderation Queue.`)) return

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
                      {r.check_every_days > 1 && <> · every {r.check_every_days} days</>}
                    </div>
                    {r.last_error && <div style={{ fontSize: '12px', color: '#dc2626', marginTop: '2px' }}>{r.last_error}</div>}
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

                {r.trusted && r.upcoming.pending > 0 && (
                  <div style={{ marginTop: '8px' }}>
                    <button style={{ ...btn, background: '#f0fdf4', borderColor: '#86efac', color: '#166534' }} disabled={busy} onClick={() => act(r, 'approve_pending')}>
                      Approve {r.upcoming.pending} pending that pass the checks
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function describe(r: SourceRow, action: string, d: any): string {
  switch (action) {
    case 'trust': return `${r.organization} is trusted: new events will go straight onto the calendar unless a check holds them.`
    case 'untrust': return `${r.organization} is no longer trusted: new events will wait in the Moderation Queue.`
    case 'approve_pending': return `Approved ${d.approved} of ${r.organization}'s pending events.${d.stillPending ? ` ${d.stillPending} still wait in the Moderation Queue with a reason.` : ''}`
    case 'pause': return `${r.organization} is paused.`
    case 'resume': return `${r.organization} is active again.`
    case 'remove': return `Removed ${r.organization}.${d.eventsDeleted ? ` Deleted ${d.eventsDeleted} events.` : ''}${d.eventsKept ? ` Kept ${d.eventsKept} that another source also lists.` : ''}`
    case 'check': {
      const parts = [
        `${d.imported || 0} new`,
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
