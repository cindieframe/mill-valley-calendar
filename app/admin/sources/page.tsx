'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../supabase'
import { AdminHeader } from '../../components/Header'

// Admin → Sources. Part 1: view only — one list of every event source for a
// town, read from the new `sources` tables, shown next to the old Import tabs
// so the copy can be checked. Actions (Check now / Pause / Remove), automatic
// checks and Add source come in parts 2–4 (project doc "Plan — one Sources page").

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
  is_aggregator: boolean
  check_every_days: number
  last_checked_at: string | null
  last_error: string | null
  upcoming: { approved: number; pending: number }
  oldApproved: number | null
}

function when(iso: string | null): string {
  if (!iso) return 'never'
  return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export default function SourcesPage() {
  const router = useRouter()
  const [selectedTown, setSelectedTown] = useState('Mill Valley')
  const [myTowns, setMyTowns] = useState<string[]>([])
  const [rows, setRows] = useState<SourceRow[]>([])
  const [totals, setTotals] = useState({ sources: 0, upcoming: 0 })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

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

  async function load() {
    setLoading(true)
    setError('')
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch('/api/admin/sources/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
      body: JSON.stringify({ town: selectedTown }),
    })
    const data = await res.json().catch(() => ({ error: 'Unexpected server response' }))
    if (!res.ok || data.error) setError(data.error || `Request failed (${res.status})`)
    else { setRows(data.sources || []); setTotals(data.totals) }
    setLoading(false)
  }

  const mismatches = rows.filter(r => r.oldApproved != null && r.oldApproved !== r.upcoming.approved)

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

      <div style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px 80px' }}>
        <h1 style={{ fontFamily: 'var(--font-serif), Georgia, serif', fontSize: '28px', fontWeight: 900, color: '#1f2937', margin: '0 0 6px' }}>
          Sources · {selectedTown}
        </h1>
        <p style={{ fontSize: '14px', color: '#6b7280', margin: '0 0 6px' }}>
          {totals.sources} sources · {totals.upcoming} upcoming approved events
        </p>
        <p style={{ fontSize: '12px', color: '#9ca3af', margin: '0 0 20px' }}>
          Preview — view only. Keep using Import for now; this page takes over once checks and actions are built.
        </p>

        {error && <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#dc2626' }}>{error}</div>}
        {loading && <div style={{ fontSize: '13px', color: '#9ca3af' }}>Loading…</div>}

        {!loading && !error && mismatches.length > 0 && (
          <div style={{ background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#92400e' }}>
            {mismatches.length} source{mismatches.length === 1 ? '' : 's'} count{mismatches.length === 1 ? 's' : ''} differently than the old screens (marked below). Send these to Claude.
          </div>
        )}

        {!loading && !error && rows.length === 0 && (
          <div style={{ fontSize: '13px', color: '#9ca3af' }}>No sources for {selectedTown} yet.</div>
        )}

        <div style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '10px', overflow: 'hidden' }}>
          {rows.map((r, i) => {
            const differs = r.oldApproved != null && r.oldApproved !== r.upcoming.approved
            return (
              <div key={r.id} style={{ padding: '12px 16px', borderTop: i === 0 ? 'none' : '1px solid #f3f4f6', background: r.status === 'paused' ? '#f9fafb' : 'white' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, fontSize: '14px', color: '#1f2937' }}>{r.organization}</span>
                  {r.status !== 'active' && <span style={{ fontSize: '11px', color: '#6b7280' }}>{r.status}</span>}
                  {r.is_aggregator && <span style={{ fontSize: '11px', color: '#854F0B' }}>aggregator</span>}
                </div>
                <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '2px' }}>
                  {METHOD_LABEL[r.method] || r.method}
                  {' · '}{r.upcoming.approved} upcoming{r.upcoming.pending ? ` (+${r.upcoming.pending} pending)` : ''}
                  {' · '}checked {when(r.last_checked_at)}
                  {r.check_every_days > 1 && <> · every {r.check_every_days} days</>}
                </div>
                {differs && (
                  <div style={{ fontSize: '12px', color: '#b45309', marginTop: '2px' }}>
                    Old screens count {r.oldApproved} upcoming for this source.
                  </div>
                )}
                {r.last_error && <div style={{ fontSize: '12px', color: '#dc2626', marginTop: '2px' }}>{r.last_error}</div>}
                {r.urls.length > 0 && (
                  <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px', wordBreak: 'break-all' }}>
                    {r.urls[0]}{r.urls.length > 1 ? ` (+${r.urls.length - 1} more page${r.urls.length > 2 ? 's' : ''})` : ''}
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
