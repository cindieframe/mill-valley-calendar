'use client'
import { useState } from 'react'
import { authFetch } from '../../lib/authFetch'

// "Find events → Add" for one organization, shared by Discover and Sources → Add source.
// Find events shows the best way to read the org (feed, WordPress, Squarespace, page
// data, or AI) and the alternatives; nothing is added until an Add button is clicked
// (Cindie, Dec 14: show first). Server: api/admin/sources/detect and /add.

export type DetectOption = {
  method: 'ical' | 'tribe' | 'squarespace' | 'jsonld' | 'revize' | 'bibliocommons' | 'ai_page'
  url: string
  label: string
  upcoming: number | null
  sample: { title: string; date: string }[]
  note?: string
  noEvents?: boolean   // AI option, but the page shows no events even in a browser
}
type Detected = { eventsPage: string; best: DetectOption; others: DetectOption[]; notes: string[] }

export type FinderState =
  | { step: 'idle' }
  | { step: 'finding' }
  | { step: 'found'; detected: Detected }
  | { step: 'adding'; detected: Detected }
  | { step: 'added'; message: string }
  | { step: 'error'; message: string; detected?: Detected }

const FREE: Record<string, boolean> = { ical: true, tribe: true, squarespace: true, jsonld: true, revize: true, bibliocommons: true, ai_page: false }

export async function findEvents(url: string, organization?: string, town?: string): Promise<FinderState> {
  try {
    const res = await authFetch('/api/admin/sources/detect', { method: 'POST', body: JSON.stringify({ url, organization, town }) })
    const data = await res.json().catch(() => ({ error: `Request failed (${res.status})` }))
    if (!res.ok || data.error) return { step: 'error', message: data.error || `Request failed (${res.status})` }
    return { step: 'found', detected: data }
  } catch {
    return { step: 'error', message: 'Couldn’t check that site. Try again.' }
  }
}

export async function addOption(p: { town: string; organization: string; option: DetectOption; website?: string; placeId?: string; isAggregator?: boolean }): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await authFetch('/api/admin/sources/add', {
      method: 'POST',
      body: JSON.stringify({
        town: p.town, organization: p.organization, method: p.option.method, url: p.option.url,
        website: p.website, placeId: p.placeId, isAggregator: p.isAggregator,
      }),
    })
    const data = await res.json().catch(() => ({ error: `Request failed (${res.status})` }))
    if (!res.ok || data.error) return { ok: false, message: data.error || `Request failed (${res.status})` }
    return { ok: true, message: data.message }
  } catch {
    return { ok: false, message: 'Adding failed. Try again.' }
  }
}

function shortDate(d: string): string {
  const [y, m, day] = d.split('-').map(Number)
  return new Date(y, m - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const pill = { border: 'none', borderRadius: '999px', padding: '5px 12px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'inherit' } as const

/** The result of Find events, with an Add button per option. */
export function FinderResult({ state, onAdd }: { state: FinderState; onAdd: (option: DetectOption) => void }) {
  if (state.step === 'idle') return null
  if (state.step === 'finding') return <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '8px' }}>Looking for the best way to read their events…</div>
  if (state.step === 'added') {
    return <div style={{ marginTop: '8px', fontSize: '12px', padding: '6px 10px', borderRadius: '6px', background: '#f0fdf4', color: '#166534' }}>✓ {state.message}</div>
  }
  const detected = state.step === 'found' || state.step === 'adding' ? state.detected : state.detected
  return (
    <div style={{ marginTop: '8px' }}>
      {state.step === 'error' && (
        <div style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '6px', background: '#fef2f2', color: '#dc2626', marginBottom: detected ? '6px' : 0 }}>⚠ {state.message}</div>
      )}
      {detected && (
        <>
          <OptionRow option={detected.best} best busy={state.step === 'adding'} onAdd={onAdd} />
          {detected.others.map(o => <OptionRow key={o.method + o.url} option={o} busy={state.step === 'adding'} onAdd={onAdd} />)}
          {detected.notes.map(n => <div key={n} style={{ fontSize: '11px', color: '#9ca3af', marginTop: '4px' }}>{n}</div>)}
        </>
      )}
    </div>
  )
}

function OptionRow({ option, best, busy, onAdd }: { option: DetectOption; best?: boolean; busy: boolean; onAdd: (o: DetectOption) => void }) {
  const free = FREE[option.method]
  // Nothing to read: say so plainly, and don't make Add look like the recommended step.
  const empty = !!option.noEvents
  const primary = best && !empty
  const count = option.upcoming == null ? '' : option.upcoming === 0 ? ' — no upcoming events right now' : ` — ${option.upcoming} upcoming`
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'flex-start',
      padding: '8px 10px', borderRadius: '8px', marginTop: '4px',
      background: best ? (free ? '#f0fdf4' : '#fffbeb') : '#f9fafb',
      border: `1px solid ${best ? (free ? '#bbf7d0' : '#fde68a') : '#f3f4f6'}`,
    }}>
      <div style={{ minWidth: 0, fontSize: '12px', color: '#374151' }}>
        <div>
          {empty
            ? <strong style={{ color: '#92400e' }}>No events found on this page</strong>
            : <>{best && <strong>Best: </strong>}{option.label}{count}
              <span style={{ color: free ? '#166534' : '#92400e' }}>{free ? ' · free' : ' · uses AI (a few cents per change)'}</span></>}
        </div>
        {option.sample.length > 0 && (
          <div style={{ color: '#6b7280', marginTop: '2px' }}>
            {option.sample.map(s => `${s.title} (${shortDate(s.date)})`).join(' · ')}
          </div>
        )}
        {option.note && <div style={{ color: '#9ca3af', marginTop: '2px' }}>{option.note}</div>}
        <div style={{ color: '#9ca3af', fontSize: '11px', marginTop: '2px', wordBreak: 'break-all' }}>{option.url}</div>
      </div>
      <button disabled={busy} onClick={() => onAdd(option)}
        style={{ ...pill, background: primary ? '#1a3d2b' : 'white', color: primary ? 'white' : '#374151', border: primary ? 'none' : '1.5px solid #d1d5db', opacity: busy ? 0.6 : 1 }}>
        {busy ? 'Adding…' : empty ? 'Add anyway' : 'Add'}
      </button>
    </div>
  )
}

/** Sources → Add source: name + address → Find events → Add. */
export function AddSourcePanel({ town, onAdded, onClose }: { town: string; onAdded: () => void; onClose: () => void }) {
  const [organization, setOrganization] = useState('')
  const [url, setUrl] = useState('')
  const [isAggregator, setIsAggregator] = useState(false)
  const [state, setState] = useState<FinderState>({ step: 'idle' })

  async function find() {
    if (!url.trim()) return
    setState({ step: 'finding' })
    setState(await findEvents(url.trim(), organization.trim() || undefined, town))
  }

  async function add(option: DetectOption) {
    if (state.step !== 'found' && state.step !== 'error') return
    const detected = state.detected
    if (!organization.trim()) { setState({ step: 'error', message: 'Enter the organization’s name first.', detected }); return }
    if (!detected) return
    setState({ step: 'adding', detected })
    const r = await addOption({ town, organization: organization.trim(), option, website: url.trim(), isAggregator })
    if (r.ok) { setState({ step: 'added', message: r.message }); onAdded() }
    else setState({ step: 'error', message: r.message, detected })
  }

  const input = { border: '1.5px solid #e5e7eb', borderRadius: '8px', padding: '8px 12px', fontSize: '13px', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' } as const
  return (
    <div style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '10px', padding: '16px', marginBottom: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '10px' }}>
        <strong style={{ fontSize: '14px', color: '#1f2937' }}>Add a source to {town}</strong>
        <button onClick={onClose} style={{ ...pill, background: 'transparent', color: '#9ca3af' }}>Close</button>
      </div>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input placeholder="Organization name" value={organization} onChange={e => setOrganization(e.target.value)} style={{ ...input, flex: '1 1 200px' }} />
        <input placeholder="Their website or events page" value={url} onChange={e => { setUrl(e.target.value); setState({ step: 'idle' }) }}
          onKeyDown={e => { if (e.key === 'Enter') find() }} style={{ ...input, flex: '2 1 280px' }} />
        <button onClick={find} disabled={!url.trim() || state.step === 'finding'} style={{ ...pill, background: '#1a3d2b', color: 'white', padding: '8px 16px', opacity: !url.trim() ? 0.5 : 1 }}>
          {state.step === 'finding' ? 'Looking…' : 'Find events'}
        </button>
      </div>
      <label style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '12px', color: '#6b7280', marginTop: '8px' }}>
        <input type="checkbox" checked={isAggregator} onChange={e => setIsAggregator(e.target.checked)} />
        Lists other organizations’ events (like Patch or a chamber of commerce)
      </label>
      <FinderResult state={state} onAdd={add} />
    </div>
  )
}
