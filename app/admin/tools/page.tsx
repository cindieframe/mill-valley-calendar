'use client'

// Admin → Tools (townstir.com/admin/tools). Super admin only.
// "Re-check categories and tags": re-runs the shared categorizer on upcoming
// events, in batches, via /api/admin/recategorize. Preview first (saves
// nothing), then Apply. Events a person submitted are never changed.

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '../../supabase'
import { authFetch } from '../../lib/authFetch'
import { AdminHeader } from '../../components/Header'

type Change = { id: number; title: string; before: { category: string; tags: string }; after: { category: string; tags: string } }
type Totals = { checked: number; changed: number; skipped: number; failed: number }

const ZERO: Totals = { checked: 0, changed: 0, skipped: 0, failed: 0 }

export default function AdminTools() {
  const [authed, setAuthed] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [running, setRunning] = useState<'' | 'preview' | 'apply'>('')
  const [totals, setTotals] = useState<Totals>(ZERO)
  const [changes, setChanges] = useState<Change[]>([])
  const [finished, setFinished] = useState<'' | 'preview' | 'apply'>('')
  const [error, setError] = useState('')
  const stopRef = useRef(false)

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user?.email) {
        const { data } = await supabase.from('admins').select('role').eq('email', session.user.email).single()
        if (data?.role === 'super_admin') setAuthed(true)
      }
      setAuthLoading(false)
    })()
  }, [])

  async function run(apply: boolean) {
    if (apply && !confirm('Save the new categories and tags for upcoming events? Events a person submitted are not changed.')) return
    setRunning(apply ? 'apply' : 'preview'); setFinished(''); setError('')
    setTotals(ZERO); setChanges([]); stopRef.current = false
    let afterId = 0
    const sum = { ...ZERO }
    try {
      while (!stopRef.current) {
        const res = await authFetch('/api/admin/recategorize', { method: 'POST', body: JSON.stringify({ afterId, apply }) })
        const data = await res.json()
        if (!res.ok) { setError(data.error || 'Something went wrong.'); break }
        sum.checked += data.checked; sum.changed += data.changed; sum.skipped += data.skipped; sum.failed += data.failed
        setTotals({ ...sum })
        setChanges(prev => [...prev, ...data.changes])
        if (data.done) { setFinished(apply ? 'apply' : 'preview'); break }
        afterId = data.lastId
      }
    } catch {
      setError('Lost connection. Run it again; already-fixed events will show no change.')
    }
    setRunning('')
  }

  const box: React.CSSProperties = { background: '#fff', borderRadius: '12px', padding: '20px 24px', marginBottom: '16px', border: '1px solid #e5e7eb' }
  const btn = (primary: boolean): React.CSSProperties => ({
    padding: '10px 18px', borderRadius: '8px', fontSize: '14px', fontWeight: 600, cursor: running ? 'not-allowed' : 'pointer',
    border: primary ? 'none' : '1px solid #d0d6db', background: primary ? '#1a3d2b' : '#fff', color: primary ? '#fff' : '#1a2530',
    opacity: running ? 0.6 : 1,
  })

  if (authLoading) return <div style={{ padding: 40 }}>Loading…</div>
  if (!authed) return <div style={{ padding: 40 }}>Super admin only. <Link href="/admin">Sign in on the admin page</Link>.</div>

  return (
    <div style={{ minHeight: '100vh', background: '#f2f3f5', fontFamily: 'var(--font-sans), system-ui, sans-serif' }}>
      <AdminHeader />
      <div style={{ maxWidth: 900, margin: '0 auto', padding: '28px 24px 60px' }}>
        <h1 style={{ fontSize: 24, fontWeight: 600, margin: '0 0 16px' }}>Tools</h1>

        <div style={box}>
          <h2 style={{ fontSize: 17, fontWeight: 600, margin: '0 0 6px' }}>Re-check categories and tags</h2>
          <p style={{ fontSize: 14, color: '#4b5563', lineHeight: 1.6, margin: '0 0 14px' }}>
            Runs the current category and tag rules on all upcoming events (approved and pending).
            Events a person submitted are skipped. Free, Live music, Sign-up required, Volunteer and
            Wellness are only added, never removed. Cost: about $0.50 per 1,000 events.
            Click <strong>Preview</strong> first: it shows what would change and saves nothing.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button disabled={!!running} onClick={() => run(false)} style={btn(false)}>{running === 'preview' ? 'Previewing…' : 'Preview'}</button>
            <button disabled={!!running} onClick={() => run(true)} style={btn(true)}>{running === 'apply' ? 'Saving…' : 'Apply changes'}</button>
            {running && <button onClick={() => { stopRef.current = true }} style={btn(false)}>Stop</button>}
          </div>

          {(running || finished || totals.checked > 0) && (
            <div style={{ marginTop: 16, fontSize: 14, color: '#1a2530' }}>
              Checked <strong>{totals.checked}</strong> · {finished === 'apply' || running === 'apply' ? 'changed' : 'would change'} <strong>{totals.changed}</strong>
              {' '}· skipped (submitted by a person) {totals.skipped}{totals.failed > 0 && <> · <span style={{ color: '#b91c1c' }}>failed {totals.failed}</span></>}
              {finished === 'preview' && <div style={{ marginTop: 6, color: '#3a7d44' }}>Preview finished. Nothing was saved. Look over the list, then click Apply changes.</div>}
              {finished === 'apply' && <div style={{ marginTop: 6, color: '#3a7d44' }}>Done. Changes saved.</div>}
            </div>
          )}
          {error && <div style={{ marginTop: 12, color: '#b91c1c', fontSize: 14 }}>{error}</div>}
        </div>

        {changes.length > 0 && (
          <div style={box}>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 10 }}>{changes.length} events {finished === 'apply' || running === 'apply' ? 'changed' : 'would change'}:</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {changes.map(c => (
                <div key={c.id} style={{ fontSize: 13, borderBottom: '1px solid #f0f1f3', paddingBottom: 8 }}>
                  <a href={`/event/${c.id}`} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600, color: '#1a2530' }}>{c.title}</a>
                  <div style={{ color: '#6b7280', marginTop: 2 }}>
                    Categories: {c.before.category || '—'} → <strong style={{ color: '#1a2530' }}>{c.after.category || '—'}</strong>
                    {'  ·  '}Tags: {c.before.tags || '—'} → <strong style={{ color: '#1a2530' }}>{c.after.tags || '—'}</strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
