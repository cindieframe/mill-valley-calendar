'use client'

// Admin → Happy hours (townstir.com/admin/happy-hours). Super admin only. Part 1 of
// the happy hours page (Dec 17, 2026): collecting the data before anything is public.
// Each town has one permanent list of places (Dec 21): "Find new places" adds the
// bars, restaurants, breweries and wineries Google knows (marked "To check"); each
// place then shows its happy hour, "Checked: none" with the date, or "Not a bar".
// Reading a website is a preview — nothing is saved until you click Save.
// /api/admin/happy-hours.

import { useEffect, useState } from 'react'
import { supabase } from '../../supabase'
import { authFetch } from '../../lib/authFetch'
import { AdminHeader } from '../../components/Header'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const TAGS = ['beer', 'wine', 'cocktails', 'food']
type Item = { days: string[]; start_time: string; end_time: string | null; deal: string; tags: string[] }
type Place = { name: string; town: string; address: string | null; website: string | null; googlePlaceId: string | null; readUrl?: string | null; note?: string }
type State = 'to_check' | 'checked' | 'not_bar'
type Saved = { id: number; name: string; town: string; address: string | null; website: string | null; google_place_id: string | null; read_url: string | null; last_checked_at: string | null; note: string | null; state: State; kinds: string[]; happy_hours: (Item & { id: number })[] }
type Draft = { key: string; place: Place; items: Item[]; note: string }
type Tab = 'to_check' | 'with' | 'none' | 'not_bar' | 'all'

const box: React.CSSProperties = { background: '#fff', borderRadius: 12, padding: '20px 24px', marginBottom: 16, border: '1px solid #e5e7eb' }
const btn = (primary = false): React.CSSProperties => ({ padding: '8px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer', border: primary ? 'none' : '1px solid #d0d6db', background: primary ? '#1a3d2b' : '#fff', color: primary ? '#fff' : '#1a2530' })
const input: React.CSSProperties = { padding: '7px 10px', border: '1px solid #d0d6db', borderRadius: 6, fontSize: 14 }
const daysLabel = (d: string[]) => d.length === 7 ? 'Every day' : d.join(', ')
const timeLabel = (i: Item) => `${i.start_time}${i.end_time ? `–${i.end_time}` : ''}`

async function call(action: string, payload: Record<string, unknown> = {}) {
  const res = await authFetch('/api/admin/happy-hours', { method: 'POST', body: JSON.stringify({ action, ...payload }) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`)
  return data
}

export default function HappyHoursAdmin() {
  const [authed, setAuthed] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [towns, setTowns] = useState<string[]>([])
  const [town, setTown] = useState('Mill Valley')
  const [places, setPlaces] = useState<Saved[]>([])
  const [tab, setTab] = useState<Tab>('to_check')
  const [finding, setFinding] = useState(false)
  const [reading, setReading] = useState<string | null>(null)       // row key being read
  const [draft, setDraft] = useState<Draft | null>(null)
  const [seeds, setSeeds] = useState<{ id: number; title: string; organization: string; town: string; description: string | null }[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user?.email) {
        const { data } = await supabase.from('admins').select('role').eq('email', session.user.email).single()
        if (data?.role === 'super_admin') setAuthed(true)
      }
      setAuthLoading(false)
      const { data: t } = await supabase.from('towns').select('name').order('name')
      setTowns((t || []).map((r: { name: string }) => r.name))
    })()
  }, [])

  useEffect(() => { if (authed) { setDraft(null); setMessage(''); loadPlaces(true) } }, [authed, town])
  useEffect(() => { if (authed) call('seeds').then(d => setSeeds(d.seeds || [])).catch(() => {}) }, [authed])

  async function loadPlaces(pickTab = false) {
    try {
      const list: Saved[] = (await call('list', { town })).places
      setPlaces(list)
      if (pickTab) setTab(list.some(p => p.state === 'to_check') ? 'to_check' : 'all')
    } catch (e) { setError(String(e)) }
  }

  async function findPlaces() {
    setFinding(true); setError(''); setMessage('')
    try {
      const d = await call('places', { town })
      if (d.failure) setError(`Google: ${d.failure}`)
      setMessage(d.added ? `Added ${d.added} new place${d.added > 1 ? 's' : ''} to check.` : `No new places — all ${d.found} Google found are already on the list.`)
      await loadPlaces()
      if (d.added) setTab('to_check')
    } catch (e) { setError(String(e)) }
    setFinding(false)
  }

  async function readPlace(p: Saved) {
    const key = `p${p.id}`
    setReading(key); setError(''); setDraft(null)
    try {
      const d = await call('find', { placeId: p.google_place_id || undefined, website: p.website || undefined, name: p.name, address: p.address, town })
      const place: Place = { ...d.place, name: p.name, readUrl: d.readUrl, note: d.note }
      setDraft({ key, place, items: d.items, note: d.note })
    } catch (e) { setError(String(e)) }
    setReading(null)
  }

  function editPlace(p: Saved) {
    setDraft({
      key: `p${p.id}`,
      place: { name: p.name, town: p.town, address: p.address, website: p.website, googlePlaceId: p.google_place_id, readUrl: p.read_url },
      items: p.happy_hours.length ? p.happy_hours.map(({ days, start_time, end_time, deal, tags }) => ({ days, start_time, end_time, deal, tags })) : [blankItem()],
      note: p.note || '',
    })
  }

  async function saveDraft() {
    if (!draft) return
    try {
      const r = await call('save', { place: { ...draft.place, note: draft.note }, items: draft.items })
      if (r.dropped > 0) setError(`${r.dropped} time${r.dropped > 1 ? 's were' : ' was'} not saved: each needs at least one day, a start time like 3:00 PM, and a deal.`)
      setDraft(null); await loadPlaces()
    } catch (e) { setError(String(e)) }
  }

  async function mark(p: Saved, state: 'not_bar' | 'to_check') {
    try { await call('mark', { placeId: p.id, state }); await loadPlaces() } catch (e) { setError(String(e)) }
  }

  async function remove(p: Saved) {
    if (!confirm(`Remove ${p.name} and its happy hours? It comes back as "To check" if Find new places finds it again — use "Not a bar" to keep it off.`)) return
    try { await call('delete', { placeId: p.id }); await loadPlaces() } catch (e) { setError(String(e)) }
  }

  if (authLoading) return <div style={{ padding: 40 }}>Loading…</div>
  if (!authed) return <div style={{ padding: 40 }}>Super admin only.</div>

  const groups: Record<Tab, Saved[]> = {
    to_check: places.filter(p => p.state === 'to_check'),
    with: places.filter(p => p.state !== 'not_bar' && p.happy_hours.length > 0),
    none: places.filter(p => p.state === 'checked' && !p.happy_hours.length),
    not_bar: places.filter(p => p.state === 'not_bar'),
    all: places,
  }
  const tabs: [Tab, string][] = [['to_check', 'To check'], ['with', 'Happy hours'], ['none', 'Nothing found'], ['not_bar', 'Not a bar'], ['all', 'All']]
  const shown = groups[tab]
  const when = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' }) : ''

  return (
    <div style={{ minHeight: '100vh', background: '#f2f3f5' }}>
      <AdminHeader />
      <div style={{ maxWidth: 980, margin: '0 auto', padding: '28px 20px' }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: '0 0 4px' }}>Happy hours</h1>
        <p style={{ fontSize: 14, color: '#4b5563', margin: '0 0 18px', lineHeight: 1.6 }}>
          Every bar and restaurant in a town, and what each one has. Nothing here is public yet.
          Reading a place’s website costs about 0.2¢; nothing is saved until you click Save.
        </p>

        <div style={{ ...box, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 14, fontWeight: 600 }}>Town
            <select value={town} onChange={e => setTown(e.target.value)} style={{ ...input, marginLeft: 8 }}>
              {towns.map(t => <option key={t}>{t}</option>)}
            </select>
          </label>
          <span style={{ fontSize: 14, color: '#4b5563' }}>
            {places.length} places · {groups.with.length} with happy hours · {groups.none.length} nothing found · {groups.to_check.length} to check
          </span>
          <span style={{ flex: 1 }} />
          <button style={btn()} onClick={() => setDraft({ key: 'new', place: { name: '', town, address: null, website: null, googlePlaceId: null }, items: [blankItem()], note: '' })}>Add by hand</button>
          <button style={btn(true)} disabled={finding} onClick={findPlaces}>{finding ? 'Finding…' : 'Find new places'}</button>
        </div>

        {error && <div style={{ ...box, color: '#b91c1c', fontSize: 14 }}>{error}</div>}
        {message && <div style={{ ...box, color: '#1a3d2b', fontSize: 14 }}>{message}</div>}

        {draft?.key === 'new' && <Editor draft={draft} setDraft={setDraft} onSave={saveDraft} onCancel={() => setDraft(null)} />}

        <div style={box}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
            {tabs.map(([t, label]) => (
              <button key={t} onClick={() => setTab(t)} style={{ ...btn(tab === t), padding: '6px 12px', fontSize: 13 }}>{label} ({groups[t].length})</button>
            ))}
          </div>
          {!places.length && <p style={{ fontSize: 14, color: '#6b7280', margin: '10px 0 0' }}>No places yet. Click “Find new places” to start.</p>}
          {places.length > 0 && !shown.length && <p style={{ fontSize: 14, color: '#6b7280', margin: '10px 0 0' }}>None.</p>}
          {shown.map(p => {
            const key = `p${p.id}`
            const status = p.state === 'not_bar' ? 'Not a bar'
              : p.state === 'to_check' ? 'To check'
              : p.happy_hours.length ? null
              : `Nothing found yet (checked ${when(p.last_checked_at)}). ${p.note || ''} If you know it has one, use Add by hand.`
            return (
              <div key={p.id} style={{ padding: '12px 0', borderTop: '1px solid #f0f1f3', fontSize: 14 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <strong style={{ fontSize: 15 }}>{p.name}</strong>
                    {p.website && <a href={p.read_url || p.website} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13, color: '#1a3d2b', marginLeft: 8 }}>website</a>}
                    {p.address && <div style={{ color: '#6b7280', fontSize: 13 }}>{p.address}{p.kinds?.length ? ` · ${p.kinds.join(', ').replace(/_/g, ' ')}` : ''}</div>}
                  </div>
                  {p.state === 'to_check' && <button style={btn(true)} disabled={reading === key} onClick={() => readPlace(p)}>{reading === key ? 'Reading…' : 'Find happy hour'}</button>}
                  {p.state === 'checked' && <button style={btn()} disabled={reading === key} onClick={() => readPlace(p)}>{reading === key ? 'Reading…' : 'Read again'}</button>}
                  {p.state !== 'not_bar' && <button style={btn()} onClick={() => editPlace(p)}>{p.happy_hours.length ? 'Edit' : 'Add by hand'}</button>}
                  {p.state !== 'not_bar' && !p.happy_hours.length && <button style={btn()} onClick={() => mark(p, 'not_bar')}>Not a bar</button>}
                  {p.state === 'not_bar' && <button style={btn()} onClick={() => mark(p, 'to_check')}>Undo</button>}
                  <button style={{ ...btn(), color: '#b91c1c' }} onClick={() => remove(p)}>Remove</button>
                </div>
                {p.happy_hours.map(h => <div key={h.id} style={{ marginTop: 4, color: '#374151' }}><strong>{daysLabel(h.days)} · {timeLabel(h)}</strong> — {h.deal} {h.tags.length > 0 && <span style={{ color: '#6b7280' }}>({h.tags.join(', ')})</span>}</div>)}
                {p.happy_hours.length > 0 && p.last_checked_at && <div style={{ marginTop: 2, fontSize: 12, color: '#9ca3af' }}>Checked {when(p.last_checked_at)}</div>}
                {status && <div style={{ marginTop: 4, color: '#9ca3af' }}>{status}</div>}
                {draft?.key === key && <div style={{ marginTop: 10 }}><Editor draft={draft} setDraft={setDraft} onSave={saveDraft} onCancel={() => setDraft(null)} /></div>}
              </div>
            )
          })}
        </div>

        {seeds.length > 0 && (
          <div style={box}>
            <h2 style={{ fontSize: 17, fontWeight: 600, margin: '0 0 6px' }}>Specials found in event sources</h2>
            <p style={{ fontSize: 13, color: '#6b7280', margin: '0 0 10px' }}>Drink and food specials kept off the calendar. Add any that run every week.</p>
            {seeds.map(s => (
              <div key={s.id} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '8px 0', borderTop: '1px solid #f0f1f3', fontSize: 14 }}>
                <div style={{ flex: 1 }}><strong>{s.title}</strong> · {s.organization} · {s.town}{s.description && <div style={{ color: '#6b7280', fontSize: 13 }}>{s.description.slice(0, 160)}</div>}</div>
                <button style={btn()} onClick={() => { setTown(s.town); setTimeout(() => setDraft({ key: 'new', place: { name: s.organization, town: s.town, address: null, website: null, googlePlaceId: null }, items: [{ ...blankItem(), deal: s.description?.slice(0, 120) || s.title }], note: '' }), 0); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Add</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function blankItem(): Item { return { days: [], start_time: '', end_time: '', deal: '', tags: [] } }

function Editor({ draft, setDraft, onSave, onCancel }: { draft: Draft; setDraft: (d: Draft) => void; onSave: () => void; onCancel: () => void }) {
  const setPlace = (k: keyof Place, v: string) => setDraft({ ...draft, place: { ...draft.place, [k]: v || null } })
  const setItem = (i: number, patch: Partial<Item>) => setDraft({ ...draft, items: draft.items.map((it, j) => j === i ? { ...it, ...patch } : it) })
  const toggle = (list: string[], v: string) => list.includes(v) ? list.filter(x => x !== v) : [...list, v]
  return (
    <div style={{ ...box, border: '2px solid #1a3d2b' }}>
      <h2 style={{ fontSize: 17, fontWeight: 600, margin: '0 0 6px' }}>{draft.place.name || 'New place'} — check before saving</h2>
      {draft.note && <p style={{ fontSize: 13, color: '#6b7280', margin: '0 0 12px' }}>{draft.note}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <input style={{ ...input, flex: '1 1 200px' }} placeholder="Place name" value={draft.place.name || ''} onChange={e => setPlace('name', e.target.value)} />
        <input style={{ ...input, flex: '2 1 260px' }} placeholder="Address" value={draft.place.address || ''} onChange={e => setPlace('address', e.target.value)} />
        <input style={{ ...input, flex: '2 1 260px' }} placeholder="Website" value={draft.place.website || ''} onChange={e => setPlace('website', e.target.value)} />
      </div>
      {draft.items.map((it, i) => (
        <div key={i} style={{ padding: '10px 0', borderTop: '1px solid #f0f1f3', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {DAYS.map(d => <label key={d} style={{ fontSize: 13, display: 'flex', gap: 3, alignItems: 'center' }}><input type="checkbox" checked={it.days.includes(d)} onChange={() => setItem(i, { days: DAYS.filter(x => toggle(it.days, d).includes(x)) })} />{d}</label>)}
            <input style={{ ...input, width: 100 }} placeholder="3:00 PM" value={it.start_time} onChange={e => setItem(i, { start_time: e.target.value })} />
            <span>to</span>
            <input style={{ ...input, width: 100 }} placeholder="6:00 PM or Close" value={it.end_time || ''} onChange={e => setItem(i, { end_time: e.target.value })} />
            <button style={{ ...btn(), padding: '5px 10px', color: '#b91c1c' }} onClick={() => setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) })}>Remove</button>
          </div>
          <input style={input} placeholder="Deal, e.g. $2 off drafts, half-price oysters" value={it.deal} onChange={e => setItem(i, { deal: e.target.value })} />
          <div style={{ display: 'flex', gap: 10 }}>
            {TAGS.map(t => <label key={t} style={{ fontSize: 13, display: 'flex', gap: 3, alignItems: 'center' }}><input type="checkbox" checked={it.tags.includes(t)} onChange={() => setItem(i, { tags: toggle(it.tags, t) })} />{t}</label>)}
          </div>
        </div>
      ))}
      {!draft.items.length && <p style={{ fontSize: 14, color: '#6b7280' }}>No happy hour found. Click Save to mark this place “Nothing found”, or “+ Add a time” to type one in.</p>}
      <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
        <button style={btn()} onClick={() => setDraft({ ...draft, items: [...draft.items, blankItem()] })}>+ Add a time</button>
        <span style={{ flex: 1 }} />
        <button style={btn()} onClick={onCancel}>Cancel</button>
        <button style={btn(true)} onClick={onSave}>Save</button>
      </div>
    </div>
  )
}
