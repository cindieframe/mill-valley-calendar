'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../supabase'
import { AdminHeader } from '../../components/Header'
import { authFetch } from '../../lib/authFetch'

export default function ImportPage() {
  const router = useRouter()
  const [tab, setTab] = useState<'ai' | 'ical' | 'feeds'>('ai')
  const [selectedTown, setSelectedTown] = useState<string>('Mill Valley')
  const [allTowns, setAllTowns] = useState<string[]>([])
  const [hiddenTowns, setHiddenTowns] = useState<string[]>([])
  const [isSuperAdmin, setIsSuperAdmin] = useState(false)

  // A source can have several pages (some sites put each event on its own page).
  const [pageUrls, setPageUrls] = useState<string[]>([''])
  const [aiOrg, setAiOrg] = useState('')
  const [aiIsAggregator, setAiIsAggregator] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiResult, setAiResult] = useState<any>(null)
  const [aiError, setAiError] = useState('')

  const [feedUrl, setFeedUrl] = useState('')
  const [icalOrg, setIcalOrg] = useState('')
  const [icalLoading, setIcalLoading] = useState(false)
  const [icalResult, setIcalResult] = useState<any>(null)
  const [icalError, setIcalError] = useState('')
  // "Upload .ics file" — for sites that block Townstir's server
  const [icsFile, setIcsFile] = useState<File | null>(null)
  const [icsUploading, setIcsUploading] = useState(false)

  const [savedSources, setSavedSources] = useState<any[]>([])
  const [myTowns, setMyTowns] = useState<string[]>([])

  // Connected feeds panel — loaded through /api/admin/feeds (admin-checked)
  const [feeds, setFeeds] = useState<any[]>([])
  const [feedsLoading, setFeedsLoading] = useState(false)
  const [feedsError, setFeedsError] = useState('')
  const [feedNotice, setFeedNotice] = useState('')
  const [busyFeedId, setBusyFeedId] = useState<number | null>(null)
  const [reextractingId, setReextractingId] = useState<string | null>(null)
  const [reextractResult, setReextractResult] = useState<any>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // Saved Sources → Pages editor
  const [editingPagesId, setEditingPagesId] = useState<string | null>(null)
  const [pagesDraft, setPagesDraft] = useState('')
  const [savingPages, setSavingPages] = useState(false)

  useEffect(() => { checkSession() }, [])
  useEffect(() => { loadSavedSources(); loadFeeds() }, [selectedTown])

  async function checkSession() {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.user?.email) { router.push('/admin'); return }
    const { data: adminData } = await supabase
      .from('admins').select('role, towns').eq('email', session.user.email).single()
    if (!adminData) { router.push('/admin'); return }
    if (adminData.role === 'super_admin') {
      setIsSuperAdmin(true)
      // Hidden (inactive) towns are listed too, so a town can be set up before launch.
      const { data: townData } = await supabase
        .from('towns').select('name, active').order('name')
      if (townData) {
        setAllTowns(townData.map((t: any) => t.name))
        setMyTowns(townData.map((t: any) => t.name))
        setHiddenTowns(townData.filter((t: any) => !t.active).map((t: any) => t.name))
      }
    } else {
      if (adminData.towns?.length) setSelectedTown(adminData.towns[0])
      setMyTowns(adminData.towns || [])
    }
  }

  // POST to an admin API route with the signed-in admin's session token.
  async function adminPost(url: string, body: any) {
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({ error: 'Unexpected server response' }))
    if (!res.ok && !data.error) data.error = `Request failed (${res.status})`
    return data
  }

  async function loadSavedSources() {
    const { data } = await supabase
      .from('organizations')
      .select('id, name, website_url, extra_urls, last_extracted_at, is_aggregator, town')
      .not('website_url', 'is', null)
      .eq('town', selectedTown)
      .order('name')
    if (data) setSavedSources(data)
  }

  async function loadFeeds() {
    setFeedsLoading(true)
    setFeedsError('')
    const data = await adminPost('/api/admin/feeds', { town: selectedTown })
    if (data.error) setFeedsError(data.error)
    else setFeeds(data.feeds || [])
    setFeedsLoading(false)
  }

  async function togglePause(feed: any) {
    setBusyFeedId(feed.id)
    setFeedNotice('')
    const data = await adminPost('/api/admin/feeds/update', { id: feed.id, action: feed.active ? 'pause' : 'resume' })
    if (data.error) alert(data.error)
    else setFeeds(prev => prev.map(f => f.id === feed.id ? { ...f, active: data.feed.active } : f))
    setBusyFeedId(null)
  }

  async function changeFeedTown(feed: any, newTown: string) {
    if (!newTown || newTown === selectedTown) return
    const n = feed.upcoming.approved + feed.upcoming.pending
    if (!confirm(`Move "${feed.organization}" to ${newTown}?\n\nIts ${n} upcoming event${n === 1 ? '' : 's'} will move to the ${newTown} calendar too.`)) return
    setBusyFeedId(feed.id)
    setFeedNotice('')
    const data = await adminPost('/api/admin/feeds/update', { id: feed.id, action: 'set_town', town: newTown })
    if (data.error) {
      alert(data.error)
    } else {
      setFeeds(prev => prev.filter(f => f.id !== feed.id))
      setFeedNotice(`Moved "${feed.organization}" and ${data.eventsMoved} upcoming event${data.eventsMoved === 1 ? '' : 's'} to ${newTown}.`)
    }
    setBusyFeedId(null)
  }

  // Re-import one feed now, with the URL it's connected with (same as the daily sync).
  async function syncFeed(feed: any) {
    setBusyFeedId(feed.id)
    setFeedNotice('')
    setFeedsError('')
    const data = await adminPost('/api/admin/feeds/sync', { id: feed.id })
    if (data.error) {
      setFeedsError(`${feed.organization}: ${data.error}`)
    } else {
      const parts = [
        `${data.imported} new`,
        data.autoApproved ? `${data.autoApproved} approved automatically` : '',
        data.held ? `${data.held} held for review` : '',
        data.updated ? `${data.updated} updated` : '',
        data.restored ? `${data.restored} restored` : '',
        data.adopted ? `${data.adopted} already listed now linked to this feed` : '',
        data.cancelled ? `${data.cancelled} marked cancelled by the organizer` : '',
        data.descriptionsFixed ? `${data.descriptionsFixed} description${data.descriptionsFixed === 1 ? '' : 's'} cleaned up` : '',
        data.hidden ? `${data.hidden} hidden (no longer in the feed)` : '',
        data.descriptionsAdded ? `${data.descriptionsAdded} description${data.descriptionsAdded === 1 ? '' : 's'} added from event pages` : '',
        data.descriptionsNotFound ? `${data.descriptionsNotFound} still without a description` : '',
        data.descriptionsRemaining ? `${data.descriptionsRemaining} more will be filled at the next daily sync (4 PM)` : '',
      ].filter(Boolean)
      setFeedNotice(`Synced "${feed.organization}": ${parts.join(' · ')}.${data.imported > (data.autoApproved || 0) ? ' Events waiting for review are in the Moderation Queue.' : ''}${data.descriptionProblem ? ` Why a description wasn't found — ${data.descriptionProblem}` : ''}`)
      await loadFeeds()
    }
    setBusyFeedId(null)
  }

  async function copyFeedUrl(feed: any) {
    try {
      await navigator.clipboard.writeText(feed.url)
      setFeedNotice(`Copied the feed address for "${feed.organization}".`)
    } catch {
      setFeedNotice(feed.url)
    }
  }

  async function removeFeed(feed: any) {
    const n = feed.upcoming.approved + feed.upcoming.pending
    if (!confirm(`Remove the feed for "${feed.organization}"?\n\nThis disconnects the feed and deletes its events (${n} upcoming), except any another source also lists. Reconnecting it later brings them back.`)) return
    setBusyFeedId(feed.id)
    setFeedNotice('')
    const data = await adminPost('/api/admin/feeds/remove', { id: feed.id })
    if (data.error) {
      alert(data.error)
    } else {
      setFeeds(prev => prev.filter(f => f.id !== feed.id))
      setFeedNotice(`Removed "${feed.organization}" and deleted ${data.eventsDeleted} event${data.eventsDeleted === 1 ? '' : 's'}.${data.eventsKept ? ` Kept ${data.eventsKept} that another source also lists.` : ''}`)
    }
    setBusyFeedId(null)
  }

  const inputStyle = {
    width: '100%', border: '1.5px solid #e5e7eb', borderRadius: '8px',
    padding: '10px 14px', fontFamily: 'var(--font-sans), system-ui, sans-serif', fontSize: '13px',
    color: '#1f2937', outline: 'none', background: 'white',
    boxSizing: 'border-box' as const,
  }

  const labelStyle = {
    display: 'block', fontSize: '11px', fontWeight: 700, color: '#374151',
    marginBottom: '5px', textTransform: 'uppercase' as const, letterSpacing: '0.8px',
  }

  async function handleAiExtract() {
    const urls = pageUrls.map(u => u.trim()).filter(Boolean)
    if (!urls.length || !aiOrg) {
      setAiError('Please enter the organization name and at least one page URL.')
      return
    }
    setAiLoading(true)
    setAiError('')
    setAiResult(null)
    try {
      // The server reads every page and saves the org as a Saved Source
      // (new pages are added to an existing source with the same name).
      const response = await authFetch('/api/extract-events', {
        method: 'POST',
        body: JSON.stringify({ urls, organization: aiOrg, isAggregator: aiIsAggregator, town: selectedTown, saveSource: true }),
      })
      const data = await response.json().catch(() => ({ error: `Request failed (${response.status})` }))
      if (data.error && !data.pages) {
        setAiError(data.error)
      } else {
        setAiResult(data)
        loadSavedSources()
        loadFeeds()
      }
    } catch {
      setAiError('Something went wrong. Please try again.')
    }
    setAiLoading(false)
  }

  async function handleReextract(org: any) {
    setReextractingId(org.id)
    setReextractResult(null)
    try {
      // The server reads the source's saved pages, name, town and aggregator flag.
      const response = await authFetch('/api/extract-events', {
        method: 'POST',
        body: JSON.stringify({ sourceId: org.id }),
      })
      const data = await response.json().catch(() => ({ error: `Request failed (${response.status})` }))
      setReextractResult({ orgId: org.id, ...data })
      if (!data.error) {
        setSavedSources(prev => prev.map(s =>
          s.id === org.id ? { ...s, last_extracted_at: new Date().toISOString() } : s
        ))
      }
    } catch {
      setReextractResult({ orgId: org.id, error: 'Something went wrong.' })
    }
    setReextractingId(null)
  }

  function sourcePages(org: any): string[] {
    return [org.website_url, ...(org.extra_urls || [])].filter(Boolean)
  }

  function openPagesEditor(org: any) {
    setEditingPagesId(org.id)
    setPagesDraft(sourcePages(org).join('\n'))
  }

  async function savePages(org: any) {
    setSavingPages(true)
    const urls = pagesDraft.split('\n').map(u => u.trim()).filter(Boolean)
    const data = await adminPost('/api/admin/sources/update', { id: org.id, urls })
    setSavingPages(false)
    if (data.error) { alert(data.error); return }
    setSavedSources(prev => prev.map(s => s.id === org.id ? { ...s, ...data.source } : s))
    setEditingPagesId(null)
  }

  async function handleDeleteSource(org: any) {
    if (!confirm(`Stop the AI source for "${org.name}"?\n\nTownstir stops reading its pages. The organization and its events stay. Use this when the org now has a connected feed, or its page has no events.`)) return
    setDeletingId(org.id)
    try {
      const response = await authFetch('/api/delete-source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: org.id }),
      })
      const data = await response.json()
      if (data.error) alert(data.error)
      else await loadSavedSources()
    } catch {
      console.error('Stop AI source failed')
    }
    setDeletingId(null)
  }

  async function toggleAggregator(org: any) {
    const newVal = !org.is_aggregator
    const { error: orgError } = await supabase.from('organizations').update({ is_aggregator: newVal }).eq('id', org.id)
    const { error: evError } = await supabase.from('events').update({ is_aggregator: newVal }).eq('organization', org.name)
    if (orgError || evError) { alert('Failed to update aggregator status.'); return }
    await loadSavedSources()
  }

  async function handleIcalImport() {
    if (!feedUrl || !icalOrg) {
      setIcalError('Please enter both a feed URL and organization name.')
      return
    }
    setIcalLoading(true)
    setIcalError('')
    setIcalResult(null)
    try {
      const response = await authFetch('/api/import-ical', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedUrl, organization: icalOrg, town: selectedTown }),
      })
      const data = await response.json()
      if (data.error) {
        setIcalError(data.error)
      } else {
        // import-ical saves the feed (with its town) — just refresh the panel
        setIcalResult(data)
        loadFeeds()
      }
    } catch {
      setIcalError('Something went wrong. Please try again.')
    }
    setIcalLoading(false)
  }

  async function handleIcsUpload() {
    if (!icsFile || !icalOrg) {
      setIcalError('Enter the organization name and choose a calendar (.ics) file.')
      return
    }
    setIcsUploading(true)
    setIcalError('')
    setIcalResult(null)
    try {
      const icsText = await icsFile.text()
      const response = await authFetch('/api/import-ics-file', {
        method: 'POST',
        // feedUrl (if typed) is saved as the org's website only
        body: JSON.stringify({ icsText, organization: icalOrg, website: feedUrl, town: selectedTown }),
      })
      const data = await response.json().catch(() => ({ error: `Upload failed (${response.status})` }))
      if (data.error) setIcalError(data.error)
      else setIcalResult(data)
    } catch {
      setIcalError('Could not read that file. Please try again.')
    }
    setIcsUploading(false)
  }

  return (
    <div style={{ minHeight: '100vh', background: '#fafaf8', fontFamily: 'var(--font-sans), system-ui, sans-serif' }}>

      <AdminHeader
        rightSlot={
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {isSuperAdmin && (
              <select
                value={selectedTown}
                onChange={e => setSelectedTown(e.target.value)}
                style={{ background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.25)', color: 'rgba(255,255,255,0.9)', borderRadius: '6px', padding: '5px 10px', fontSize: '13px', fontFamily: 'var(--font-sans), system-ui, sans-serif', cursor: 'pointer', outline: 'none' }}>
                {allTowns.map(t => <option key={t} value={t}>{t}{hiddenTowns.includes(t) ? ' (hidden)' : ''}</option>)}
              </select>
            )}
            <button onClick={() => router.push('/admin/sources')}
              style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
              Sources
            </button>
            <button onClick={() => router.push('/admin')}
              style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
              ← Moderation Queue
            </button>
            <button onClick={() => router.push('/')}
              style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
              Calendar
            </button>
          </div>
        }
      />

      <div style={{ maxWidth: '640px', margin: '0 auto', padding: '40px 24px 80px' }}>
        <h1 style={{ fontFamily: 'var(--font-serif), Georgia, serif', fontSize: '28px', fontWeight: 900, color: '#1f2937', marginBottom: '6px' }}>
          Import Events
        </h1>
        <p style={{ fontSize: '14px', color: '#9ca3af', marginBottom: '28px' }}>
          Importing for: <strong style={{ color: '#1f2937' }}>{selectedTown}</strong>
        </p>

        {/* Tabs */}
        <div style={{ display: 'flex', marginBottom: '28px', border: '1.5px solid #e5e7eb', borderRadius: '10px', overflow: 'hidden' }}>
          <button onClick={() => setTab('ai')}
            style={{ flex: 1, padding: '12px', border: 'none', borderRight: '1.5px solid #e5e7eb', background: tab === 'ai' ? '#1a3d2b' : 'white', color: tab === 'ai' ? 'white' : '#6b7280', fontWeight: 700, fontSize: '14px', cursor: 'pointer' }}>
            AI — Any Website
          </button>
          <button onClick={() => setTab('ical')}
            style={{ flex: 1, padding: '12px', border: 'none', background: tab === 'ical' ? '#1a3d2b' : 'white', color: tab === 'ical' ? 'white' : '#6b7280', fontWeight: 700, fontSize: '14px', cursor: 'pointer' }}>
            📅 iCal Feed
          </button>
          <button onClick={() => setTab('feeds')}
            style={{ flex: 1, padding: '12px', border: 'none', borderLeft: '1.5px solid #e5e7eb', background: tab === 'feeds' ? '#1a3d2b' : 'white', color: tab === 'feeds' ? 'white' : '#6b7280', fontWeight: 700, fontSize: '14px', cursor: 'pointer' }}>
            🔄 Connected Feeds
          </button>
        </div>

        {/* AI TAB */}
        {tab === 'ai' && (
          <div>
            <div style={{ background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: '10px', padding: '14px 18px', marginBottom: '24px', fontSize: '13px', color: '#166534', lineHeight: 1.6 }}>
              <strong>How this works:</strong> Paste in any org's events page and Claude will read it and pull out all upcoming events automatically. No iCal feed needed.
            </div>

            <div style={{ marginBottom: '14px' }}>
              <label style={labelStyle}>Organization Name</label>
              <input style={inputStyle} placeholder="e.g. Depot Bookstore & Cafe"
                value={aiOrg} onChange={e => setAiOrg(e.target.value)} />
            </div>

            <div style={{ marginBottom: '20px' }}>
              <label style={labelStyle}>Events Page URL{pageUrls.length > 1 ? 's' : ''}</label>
              {pageUrls.map((url, i) => (
                <div key={i} style={{ display: 'flex', gap: '6px', marginBottom: '6px' }}>
                  <input style={inputStyle} placeholder={i === 0 ? 'e.g. https://depotbookstore.com/events' : 'Another page with events'}
                    value={url} onChange={e => setPageUrls(prev => prev.map((u, j) => j === i ? e.target.value : u))} />
                  {pageUrls.length > 1 && (
                    <button type="button" title="Remove this page"
                      onClick={() => setPageUrls(prev => prev.filter((_, j) => j !== i))}
                      style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '8px', color: '#9ca3af', cursor: 'pointer', padding: '0 12px', fontSize: '14px' }}>
                      ✕
                    </button>
                  )}
                </div>
              ))}
              {pageUrls.length < 10 && (
                <button type="button" onClick={() => setPageUrls(prev => [...prev, ''])}
                  style={{ background: 'none', border: 'none', color: '#1a3d2b', fontSize: '13px', fontWeight: 600, cursor: 'pointer', padding: '4px 0' }}>
                  + Add another page
                </button>
              )}
              <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '5px' }}>
                Tip: link directly to their /events or /calendar page. If each event has its own page (no single events list), add each page — they're saved together and re-extracted together.
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '20px' }}>
              <input type="checkbox" id="aggregator-check" checked={aiIsAggregator}
                onChange={e => setAiIsAggregator(e.target.checked)}
                style={{ width: '14px', height: '14px', cursor: 'pointer' }} />
              <label htmlFor="aggregator-check" style={{ fontSize: '13px', color: '#6b7280', cursor: 'pointer' }}>
                This is an aggregator (e.g. Patch, Chamber listing) — not the event organizer
              </label>
            </div>

            {aiError && (
              <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px', color: '#dc2626' }}>
                ⚠️ {aiError}
              </div>
            )}

            <button onClick={handleAiExtract} disabled={aiLoading}
              style={{ width: '100%', background: '#1a3d2b', color: 'white', border: 'none', padding: '14px', borderRadius: '999px', fontSize: '15px', fontWeight: 700, cursor: aiLoading ? 'not-allowed' : 'pointer', opacity: aiLoading ? 0.7 : 1, marginBottom: '28px' }}>
              {aiLoading
                ? (pageUrls.filter(u => u.trim()).length > 1 ? `Reading ${pageUrls.filter(u => u.trim()).length} pages…` : 'Reading page…')
                : 'Extract Events with AI'}
            </button>

            {aiResult && (
              <div>
                {aiResult.imported > 0 ? (
                  <div style={{ background: '#f0fdf4', borderRadius: '12px', padding: '20px', border: '1.5px solid #86efac', marginBottom: '24px' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#16803c', marginBottom: '8px' }}>
                      ✅ Done! Imported {aiResult.imported} of {aiResult.total} events
                    </h3>
                    <div style={{ fontSize: '13px', color: '#166534', marginBottom: '12px' }}>
                      {aiResult.skipped} skipped (already exist)
                    </div>
                    {aiResult.feedDetected && (
                      <div style={{ fontSize: '12px', color: '#166534', background: '#dcfce7', borderRadius: '6px', padding: '6px 10px', marginBottom: '10px' }}>
                        📡 iCal feed auto-detected: {aiResult.feedDetected}
                      </div>
                    )}
                    {aiResult.results?.map((r: any, i: number) => (
                      <div key={i} style={{ background: 'white', borderRadius: '8px', padding: '10px 14px', marginBottom: '6px', fontSize: '12px' }}>
                        <div style={{ fontWeight: 700, color: '#1f2937', marginBottom: '2px' }}>{r.title}</div>
                        <div style={{ color: '#9ca3af' }}>{r.date}{r.time ? ` · ${r.time}` : ''} &nbsp;·&nbsp; 🏷️ {r.categories || 'community'}</div>
                      </div>
                    ))}
                    <button onClick={() => router.push('/admin')}
                      style={{ marginTop: '12px', background: '#1a3d2b', color: 'white', border: 'none', padding: '10px 24px', borderRadius: '999px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}>
                      Review in Moderation Queue →
                    </button>
                  </div>
                ) : (
                  <div style={{ background: '#fff7ed', borderRadius: '12px', padding: '20px', border: '1.5px solid #fed7aa', marginBottom: '24px' }}>
                    <h3 style={{ fontSize: '15px', fontWeight: 700, color: '#c2410c', marginBottom: '8px' }}>No new events found</h3>
                    <p style={{ fontSize: '13px', color: '#9a3412', margin: 0 }}>
                      {aiResult.message || 'Try linking directly to their /events or /calendar page.'}
                    </p>
                  </div>
                )}

                {aiResult.pages && (
                  <div style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '10px', padding: '12px 16px', marginBottom: '24px', fontSize: '12px' }}>
                    <div style={{ fontWeight: 700, color: '#374151', marginBottom: '6px' }}>Pages read</div>
                    {aiResult.pages.map((p: any) => (
                      <div key={p.url} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '3px 0', color: p.error ? '#dc2626' : '#374151' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.url}</span>
                        <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                          {p.error ? `⚠️ ${p.error}` : `${p.imported} new · ${p.skipped} skipped`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Saved Sources */}
            {savedSources.length > 0 && (
              <div style={{ marginTop: '8px' }}>
                <h3 style={{ fontSize: '14px', fontWeight: 700, color: '#1f2937', marginBottom: '12px' }}>
                  🔁 Saved Sources — Re-extract anytime
                </h3>
                {savedSources.map(org => (
                  <div key={org.id} style={{ background: 'white', border: '1.5px solid #e5e7eb', borderRadius: '10px', padding: '14px 16px', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: '14px', color: '#1f2937' }}>{org.name}</div>
                        <LastRead at={org.last_extracted_at} />
                        <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{org.website_url}</div>
                        <button onClick={() => editingPagesId === org.id ? setEditingPagesId(null) : openPagesEditor(org)}
                          style={{ background: 'none', border: 'none', padding: 0, marginTop: '2px', fontSize: '11px', color: '#1a3d2b', fontWeight: 600, cursor: 'pointer' }}>
                          {sourcePages(org).length > 1 ? `${sourcePages(org).length} pages` : '1 page'} · {editingPagesId === org.id ? 'close' : 'edit pages'}
                        </button>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end', marginLeft: 'auto' }}>
                        <button onClick={() => toggleAggregator(org)}
                          style={{ background: 'none', border: 'none', fontSize: '11px', color: org.is_aggregator ? '#854F0B' : '#9ca3af', fontWeight: org.is_aggregator ? 600 : 400, cursor: 'pointer', padding: '0 4px', whiteSpace: 'nowrap' as const }}>
                          {org.is_aggregator ? 'Aggregator ✓' : 'Aggregator'}
                        </button>
                        <button onClick={() => handleDeleteSource(org)} disabled={deletingId === org.id}
                          style={{ background: 'white', color: '#dc2626', border: '1.5px solid #dc2626', padding: '8px 16px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: deletingId === org.id ? 'not-allowed' : 'pointer', opacity: deletingId === org.id ? 0.7 : 1, whiteSpace: 'nowrap' as const }}>
                          {deletingId === org.id ? 'Stopping…' : 'Stop AI source'}
                        </button>
                        <button onClick={() => handleReextract(org)} disabled={reextractingId === org.id}
                          style={{ background: '#1a3d2b', color: 'white', border: 'none', padding: '8px 16px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: reextractingId === org.id ? 'not-allowed' : 'pointer', opacity: reextractingId === org.id ? 0.7 : 1, whiteSpace: 'nowrap' as const }}>
                          {reextractingId === org.id ? 'Reading…' : 'Re-extract'}
                        </button>
                      </div>
                    </div>
                    {editingPagesId === org.id && (
                      <div style={{ marginTop: '10px' }}>
                        <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '4px' }}>One page address per line. Re-extract reads all of them.</div>
                        <textarea value={pagesDraft} onChange={e => setPagesDraft(e.target.value)} rows={Math.min(10, Math.max(3, pagesDraft.split('\n').length + 1))}
                          style={{ ...inputStyle, fontFamily: 'monospace', fontSize: '12px', resize: 'vertical' as const }} />
                        <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                          <button onClick={() => savePages(org)} disabled={savingPages}
                            style={{ background: '#1a3d2b', color: 'white', border: 'none', padding: '7px 16px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: savingPages ? 'not-allowed' : 'pointer', opacity: savingPages ? 0.7 : 1 }}>
                            {savingPages ? 'Saving…' : 'Save pages'}
                          </button>
                          <button onClick={() => setEditingPagesId(null)}
                            style={{ background: 'white', color: '#6b7280', border: '1.5px solid #e5e7eb', padding: '7px 16px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                    {reextractResult?.orgId === org.id && (
                      <div style={{ marginTop: '10px', fontSize: '12px', color: reextractResult.error ? '#dc2626' : '#16803c', background: reextractResult.error ? '#fee2e2' : '#f0fdf4', borderRadius: '6px', padding: '8px 12px' }}>
                        {reextractResult.error ? `⚠️ ${reextractResult.error}` : reextractResult.imported > 0 ? `✅ Imported ${reextractResult.imported} new events!` : 'No new events found — all up to date!'}
                        {reextractResult.pages?.some((p: any) => p.error) && (
                          <div style={{ marginTop: '4px', color: '#dc2626' }}>
                            {reextractResult.pages.filter((p: any) => p.error).map((p: any) => `⚠️ ${p.url}: ${p.error}`).join(' · ')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ICAL TAB */}
        {tab === 'ical' && (
          <div>
            <h3 style={{ fontSize: '14px', fontWeight: 700, color: '#1f2937', marginBottom: '16px' }}>
              ➕ Add New iCal Feed
            </h3>

            <div style={{ marginBottom: '14px' }}>
              <label style={labelStyle}>Organization</label>
              <input style={inputStyle} placeholder="e.g. Mill Valley Library"
                value={icalOrg} onChange={e => setIcalOrg(e.target.value)} />
            </div>

            <div style={{ marginBottom: '20px' }}>
              <label style={labelStyle}>iCal Feed URL</label>
              <input style={inputStyle} placeholder="https://calendar.google.com/calendar/ical/..."
                value={feedUrl} onChange={e => setFeedUrl(e.target.value)} />
              <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '5px' }}>
                Google Calendar: Settings → your calendar → Integrate calendar → copy the iCal link
              </div>
            </div>

            {icalError && (
              <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px', color: '#dc2626' }}>
                ⚠️ {icalError}
              </div>
            )}

            <button onClick={handleIcalImport} disabled={icalLoading}
              style={{ width: '100%', background: '#1a3d2b', color: 'white', border: 'none', padding: '14px', borderRadius: '999px', fontSize: '15px', fontWeight: 700, cursor: icalLoading ? 'not-allowed' : 'pointer', opacity: icalLoading ? 0.7 : 1, marginBottom: '28px' }}>
              {icalLoading ? 'Importing…' : 'Import iCal Feed'}
            </button>

            {/* Upload .ics file — for sites that block Townstir's server */}
            <div style={{ background: 'white', border: '1.5px dashed #d1d5db', borderRadius: '12px', padding: '16px 18px', marginBottom: '28px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#1f2937', marginBottom: '4px' }}>
                Or upload a calendar file (.ics)
              </div>
              <div style={{ fontSize: '12px', color: '#6b7280', marginBottom: '12px', lineHeight: 1.5 }}>
                For sites that block Townstir. Open the feed address in your browser to download the file, then upload it here
                (uses the Organization above). It won't sync automatically — upload a fresh file now and then; events you already have are skipped.
              </div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input type="file" accept=".ics,text/calendar"
                  onChange={e => setIcsFile(e.target.files?.[0] || null)}
                  style={{ fontSize: '13px', flex: 1, minWidth: '200px' }} />
                <button onClick={handleIcsUpload} disabled={icsUploading || !icsFile}
                  style={{ background: 'white', color: '#1a3d2b', border: '1.5px solid #1a3d2b', padding: '9px 20px', borderRadius: '999px', fontSize: '13px', fontWeight: 700, cursor: icsUploading || !icsFile ? 'not-allowed' : 'pointer', opacity: icsUploading || !icsFile ? 0.6 : 1 }}>
                  {icsUploading ? 'Importing…' : 'Upload & import'}
                </button>
              </div>
            </div>

            {icalResult && (
              <div style={{ background: '#f0fdf4', borderRadius: '12px', padding: '20px', border: '1.5px solid #86efac', marginBottom: '28px' }}>
                <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#16803c', marginBottom: '12px' }}>✅ Import Complete!</h3>
                <div style={{ fontSize: '14px', color: '#166534', marginBottom: '16px' }}>
                  <strong>{icalResult.imported}</strong> events imported &nbsp;·&nbsp;
                  <strong>{icalResult.skipped}</strong> skipped &nbsp;·&nbsp;
                  <strong>{icalResult.total}</strong> total in {icalResult.source === 'file' ? 'file' : 'feed'}
                  {icalResult.descriptionsFixed > 0 && <> &nbsp;·&nbsp; <strong>{icalResult.descriptionsFixed}</strong> cut-off descriptions fixed</>}
                  {icalResult.adopted > 0 && <> &nbsp;·&nbsp; <strong>{icalResult.adopted}</strong> already listed (from AI or by hand) now linked to this feed</>}
                  {icalResult.emptyFeed && <><br />Connected, but the feed has no upcoming events right now. It syncs daily, so new events appear when the organization posts them.</>}
                </div>
                {icalResult.descriptionSamples?.length > 0 && (
                  <details style={{ background: 'white', border: '1px solid #d1d5db', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '12px', color: '#374151' }}>
                    <summary style={{ fontWeight: 700, cursor: 'pointer' }}>Descriptions that look cut off ({icalResult.descriptionSamples.length})</summary>
                    {icalResult.descriptionSamples.map((d: any, i: number) => (
                      <div key={i} style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #e5e7eb', wordBreak: 'break-word' }}>
                        <div style={{ fontWeight: 700 }}>{d.title} <span style={{ fontWeight: 400, color: '#6b7280' }}>(matched by {d.matchedBy})</span></div>
                        <div><strong>Saved:</strong> {d.saved}</div>
                        <div><strong>Feed (cleaned):</strong> {d.feed}</div>
                        <div><strong>Feed (raw):</strong> <code>{d.raw}</code></div>
                      </div>
                    ))}
                  </details>
                )}
                {icalResult.descriptionMismatch && (
                  <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '12px', color: '#78350f' }}>
                    <div style={{ fontWeight: 700, marginBottom: '4px' }}>A saved description is shorter than the feed’s and wasn’t updated: {icalResult.descriptionMismatch.title}</div>
                    <div><strong>Saved:</strong> {icalResult.descriptionMismatch.saved}</div>
                    <div><strong>Feed:</strong> {icalResult.descriptionMismatch.feed}</div>
                  </div>
                )}
                {icalResult.results?.map((r: any, i: number) => (
                  <div key={i} style={{ background: 'white', borderRadius: '8px', padding: '10px 14px', marginBottom: '6px', fontSize: '12px' }}>
                    <div style={{ fontWeight: 700, color: '#1f2937', marginBottom: '2px' }}>{r.title}</div>
                    <div style={{ color: '#9ca3af' }}>{r.date} &nbsp;·&nbsp; 🏷️ {r.categories} &nbsp;·&nbsp; {r.tags || 'no tags'}</div>
                  </div>
                ))}
                <button onClick={() => router.push('/admin')}
                  style={{ marginTop: '16px', background: '#1a3d2b', color: 'white', border: 'none', padding: '10px 24px', borderRadius: '999px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}>
                  Review in Moderation Queue →
                </button>
              </div>
            )}

          </div>
        )}

        {/* CONNECTED FEEDS TAB — every auto-synced source for this town (iCal feeds and Squarespace pages).
            Manual AI-extract sources are not here; they stay under Saved Sources on the AI tab. */}
        {tab === 'feeds' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '4px' }}>
          <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Connected feeds</h2>
          <button onClick={loadFeeds} disabled={feedsLoading}
            style={{ background: 'none', border: 'none', color: '#6b7280', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline' }}>
            {feedsLoading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        <p style={{ fontSize: '12px', color: '#9ca3af', margin: '0 0 16px' }}>
          Feeds sync automatically once a day at 4 PM. Use Sync now to re-import one right away. Paused feeds keep their events but stop syncing. AI-extract sources are manual — find them under Saved Sources on the AI tab.
        </p>

        {feedNotice && (
          <div style={{ background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#166534' }}>
            {feedNotice}
          </div>
        )}
        {feedsError && (
          <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#dc2626' }}>
            ⚠️ {feedsError}
          </div>
        )}
        {!feedsLoading && !feedsError && feeds.length === 0 && (
          <div style={{ fontSize: '13px', color: '#9ca3af' }}>No feeds connected for {selectedTown} yet.</div>
        )}

        {feeds.map(feed => {
          const busy = busyFeedId === feed.id
          return (
            <div key={feed.id} style={{ background: feed.active ? 'white' : '#f9fafb', border: '1.5px solid #e5e7eb', borderRadius: '10px', padding: '14px 16px', marginBottom: '8px', opacity: busy ? 0.6 : 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, fontSize: '14px', color: '#1f2937' }}>{feed.organization}</span>
                    <span style={{
                      fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', border: '1px solid',
                      ...(feed.active
                        ? { background: '#f0fdf4', color: '#16803c', borderColor: '#86efac' }
                        : { background: '#f3f4f6', color: '#6b7280', borderColor: '#d1d5db' }),
                    }}>
                      {feed.active ? 'Active' : 'Paused'}
                    </span>
                    <span style={{ fontSize: '10px', color: '#9ca3af' }}>{feed.source === 'ical' ? 'iCal' : 'Web page'}</span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '3px', wordBreak: 'break-all' }}>
                    {feed.url}{' '}
                    <button onClick={() => copyFeedUrl(feed)}
                      style={{ background: 'none', border: 'none', padding: 0, color: '#6b7280', fontSize: '11px', cursor: 'pointer', textDecoration: 'underline' }}>
                      Copy
                    </button>
                  </div>
                  <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '3px' }}>
                    {feed.upcoming.approved} approved · {feed.upcoming.pending} pending upcoming
                    {feed.upcoming.noDescription > 0 && <> · <span style={{ color: '#b45309' }}>{feed.upcoming.noDescription} need a description</span></>}
                    {feed.last_synced && <> · synced {new Date(feed.last_synced).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</>}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                  {myTowns.length > 1 && (
                    <select value="" disabled={busy} onChange={e => changeFeedTown(feed, e.target.value)}
                      style={{ border: '1.5px solid #e5e7eb', borderRadius: '999px', padding: '6px 10px', fontSize: '12px', color: '#374151', background: 'white', cursor: 'pointer' }}>
                      <option value="">Move to…</option>
                      {myTowns.filter(t => t !== selectedTown).map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  )}
                  <button onClick={() => syncFeed(feed)} disabled={busy}
                    style={{ background: '#1f2937', color: 'white', border: '1.5px solid #1f2937', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer' }}>
                    {busy ? 'Working…' : 'Sync now'}
                  </button>
                  <button onClick={() => togglePause(feed)} disabled={busy}
                    style={{ background: 'white', color: '#374151', border: '1.5px solid #d1d5db', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer' }}>
                    {feed.active ? 'Pause' : 'Resume'}
                  </button>
                  <button onClick={() => removeFeed(feed)} disabled={busy}
                    style={{ background: 'white', color: '#dc2626', border: '1.5px solid #dc2626', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer' }}>
                    Remove
                  </button>
                </div>
              </div>
            </div>
          )
        })}

        </>)}
      </div>
    </div>
  )
}

// How long ago a saved source was last read, colored so stale ones stand out.
function LastRead({ at }: { at: string | null }) {
  if (!at) {
    return <div style={{ display: 'inline-block', marginTop: '4px', fontSize: '12px', fontWeight: 600, color: '#991b1b', background: '#fee2e2', borderRadius: '999px', padding: '2px 10px' }}>Never read</div>
  }
  const when = new Date(at)
  const tz = 'America/Los_Angeles'
  const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: tz })
  const days = Math.round((new Date(dayKey(new Date())).getTime() - new Date(dayKey(when)).getTime()) / 86400000)
  const date = when.toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric' })
  const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
  const [color, bg] = days <= 7 ? ['#166534', '#dcfce7'] : days <= 14 ? ['#854d0e', '#fef3c7'] : ['#991b1b', '#fee2e2']
  return (
    <div style={{ display: 'inline-block', marginTop: '4px', fontSize: '12px', fontWeight: 600, color, background: bg, borderRadius: '999px', padding: '2px 10px' }}>
      Last read {date} · {ago}
    </div>
  )
}
