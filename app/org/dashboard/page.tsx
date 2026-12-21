'use client'

import { shrinkImage, IMAGE_CACHE } from '../../lib/shrinkImage'
import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../supabase'
import { OrgHeader } from '../../components/Header'
import { authFetch } from '../../lib/authFetch'
import { withContactEmails } from '../../lib/eventContacts'

type Event = {
  id: number
  title: string
  date: string
  time: string
  end_time: string
  location: string
  address: string
  organization: string
  category: string
  tags: string
  cost: string
  age: string
  description: string
  email: string
  contact_email?: string | null
  website: string
  meeting_link: string
  status: string
  verified: boolean
  unpublished_note?: string
  rejected_note?: string
}

const CATEGORIES = [
  { label: '🥾 Outdoors, Sports & Movement', value: 'outdoors', ex: 'Hikes, yoga, leagues, races, running clubs, martial arts' },
  { label: '🎭 Arts & Performances', value: 'arts', ex: 'Concerts, film screenings, theater, open studios, open mic' },
  { label: '🍷 Food, Drink & Social', value: 'food', ex: 'Farmers markets, potlucks, mixers, wine tastings, trivia' },
  { label: '🤝 Volunteer & Community', value: 'community', ex: 'Trail cleanups, food bank, habitat restoration, protests' },
  { label: '👨‍👩‍👧 Family & Youth', value: 'family', ex: 'Storytime, kids workshops, school events, family activities' },
  { label: '📚 Classes & Lectures', value: 'classes', ex: 'Cooking, photography, pickleball lessons, lectures, demos' },
  { label: '🏛️ Local Government', value: 'gov', ex: 'City council, planning commission, town halls, hearings' },
]

const timeSlots: string[] = []
for (let h = 0; h < 24; h++) {
  for (const m of [0, 30]) {
    const ampm = h >= 12 ? 'PM' : 'AM'
    const hour = h % 12 || 12
    const label = `${hour}:${String(m).padStart(2, '0')} ${ampm}`
    const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    timeSlots.push(`${value}|${label}`)
  }
}

export default function OrgDashboard() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [org, setOrg] = useState<any>(null)

  const [events, setEvents] = useState<Event[]>([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [showEventModal, setShowEventModal] = useState(false)
  const [editingEvent, setEditingEvent] = useState<Event | null>(null)
  const [eventForm, setEventForm] = useState<Partial<Event>>({})
  const [eventSaving, setEventSaving] = useState(false)
  const [eventError, setEventError] = useState('')
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null)
  const [showContactModal, setShowContactModal] = useState(false)
  const [contactSubject, setContactSubject] = useState('')
  const [contactMessage, setContactMessage] = useState('')
  const [contactSending, setContactSending] = useState(false)
  const [contactSent, setContactSent] = useState(false)
  const [eventImageUrl, setEventImageUrl] = useState('')
  const [eventImageUploading, setEventImageUploading] = useState(false)
  const locationInputRef = useRef<any>(null)
  const autocompleteRef = useRef<any>(null)
  const [csvImporting, setCsvImporting] = useState(false)
const [csvResult, setCsvResult] = useState<any>(null)
const [uploadingBanner, setUploadingBanner] = useState(false)

  useEffect(() => {
    if (!showEventModal) return
    if (typeof window === 'undefined') return
    const initAutocomplete = () => {
      if (!locationInputRef.current) return
      if (autocompleteRef.current) return
      const autocomplete = new (window as any).google.maps.places.Autocomplete(
        locationInputRef.current,
        {
          types: ['establishment', 'geocode'],
          componentRestrictions: { country: 'us' },
          // Only what we use. Without this Google returns (and bills) every
          // field, at its most expensive Place Details tier.
          fields: ['name', 'formatted_address'],
        }
      )
      autocomplete.addListener('place_changed', () => {
        const place = autocomplete.getPlace()
        setEventForm(prev => ({
          ...prev,
          location: place.name || prev.location,
          address: place.formatted_address || prev.address,
        }))
      })
      autocompleteRef.current = autocomplete
    }
    if ((window as any).google?.maps?.places) {
      setTimeout(initAutocomplete, 100)
      return
    }
    if (document.querySelector('script[src*="maps.googleapis.com"]')) {
      setTimeout(initAutocomplete, 500)
      return
    }
    const script = document.createElement('script')
    script.src = `https://maps.googleapis.com/maps/api/js?key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY}&libraries=places`
    script.async = true
    script.onload = () => setTimeout(initAutocomplete, 100)
    document.head.appendChild(script)
    return () => { autocompleteRef.current = null }
  }, [showEventModal])
  useEffect(() => { loadOrg() }, [])

  async function loadOrg() {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.push('/org/login'); return }
    let { data, error } = await supabase
      .from('organizations').select('*').eq('user_id', user.id).single()
    if (!data && user.user_metadata?.org_name) {
      const { data: newOrg, error: insertError } = await supabase
  .from('organizations')
  .insert([{
    user_id: user.id,
    name: user.user_metadata.org_name,
    email: user.user_metadata.org_email,
    description: user.user_metadata.org_description || '',
    website: user.user_metadata.org_website || '',
    phone: user.user_metadata.org_phone || '',
    instagram: user.user_metadata.org_instagram || '',
    facebook: user.user_metadata.org_facebook || '',
    canonical_name: user.user_metadata.org_canonical_name || '',
    town: user.user_metadata.org_town || null,
  }])
        .select().single()
      if (insertError || !newOrg) { router.push('/org/login'); return }
      data = newOrg
    }
    if (error || !data) { router.push('/org/login'); return }
    setOrg(data)
    setLoading(false)
    loadEvents(data.name)
  }

async function loadEvents(orgName: string) {
  setEventsLoading(true)
  const { data, error } = await supabase
    .from('events').select('*').ilike('organization', orgName)
    .order('date', { ascending: true })
  if (!error && data) setEvents(await withContactEmails(data))
  setEventsLoading(false)
}

  function openAddEvent() {
    setEditingEvent(null)
    setEventForm({ organization: org.name, status: 'pending' })
    setEventError('')
    setEventImageUrl('')
    setShowEventModal(true)
  }

  function openEditEvent(event: Event) {
    setEditingEvent(event)
    setEventForm({ ...event })
    setEventError('')
    setEventImageUrl((event as any).image_url || '')
    setShowEventModal(true)
  }

 function openDuplicateEvent(event: Event) {
    setEditingEvent(null)
    setEventForm({ ...event, id: undefined, status: 'pending' })
    setEventError('')
    setEventImageUrl('')
    setShowEventModal(true)
  }

  async function handleDeleteEvent(id: number) {
    const { error } = await supabase.from('events').delete().eq('id', id)
    if (error) { setError('Failed to delete event: ' + error.message) }
    else { setEvents(events.filter(e => e.id !== id)); setDeleteConfirmId(null) }
  }

  async function handleSaveEvent() {
    if (!eventForm.title?.trim()) { setEventError('Title is required'); return }
    if (!eventForm.date) { setEventError('Date is required'); return }
    setEventSaving(true)
    setEventError('')

    const { data: existing } = await supabase
      .from('events').select('id')
      .ilike('organization', org.name)
      .ilike('title', eventForm.title.trim())
      .eq('date', eventForm.date)
      .neq('id', editingEvent?.id ?? 0)
      .limit(1)

    if (existing && existing.length > 0) {
      setEventError('An event with this title and date already exists. Rename it or change the date.')
      setEventSaving(false)
      return
    }

    const formatTime = (val: string) => {
      if (!val) return ''
      const [h, m] = val.split(':').map(Number)
      const ampm = h >= 12 ? 'PM' : 'AM'
      const hour = h % 12 || 12
      return `${hour}:${String(m).padStart(2, '0')} ${ampm}`
    }

    const payload = {
      title: eventForm.title,
      date: eventForm.date,
      time: formatTime(eventForm.time || ''),
      end_time: formatTime(eventForm.end_time || ''),
      location: eventForm.location || '',
      address: eventForm.address || '',
      organization: org.name,
      category: eventForm.category || '',
      tags: eventForm.tags || '',
      cost: eventForm.cost || '',
      age: eventForm.age || '',
      description: eventForm.description || '',
      email: eventForm.email || '',
      contact_email: eventForm.contact_email || null,
      website: eventForm.website || '',
      meeting_link: eventForm.meeting_link || '',
      image_url: eventImageUrl || null,
      status: editingEvent ? eventForm.status : 'pending',
      verified: org.verified || false,
    }

    if (editingEvent) {
      const { data, error } = await supabase
        .from('events').update(payload).eq('id', editingEvent.id).select().single()
      if (error) { setEventError(error.message); setEventSaving(false); return }
      // The saved row's email is stored privately; keep the one just entered on screen.
      setEvents(events.map(e => e.id === editingEvent.id ? { ...data, email: payload.email } : e))
    } else {
      // Created server-side: the org's name, town and pending status are set there,
      // and the admin + confirmation emails are sent from the server.
      const res = await authFetch('/api/org/events', {
        method: 'POST',
        body: JSON.stringify({ event: payload }),
      })
      const result = await res.json().catch(() => ({ error: 'Unexpected server response' }))
      if (!res.ok || result.error) { setEventError(result.error || 'Could not save the event'); setEventSaving(false); return }
      setEvents([...events, result.event].sort((a, b) => a.date.localeCompare(b.date)))
    }

    setEventSaving(false)
    setShowEventModal(false)
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) { setError('Logo must be under 2MB'); return }
    setUploadingLogo(true)
    setError('')
    const small = await shrinkImage(file, 400)
    const ext = small.ext
    const fileName = `${org.id}.${ext}`
    const { error: uploadError } = await supabase.storage
      .from('org-logos').upload(fileName, small.file, { upsert: true, contentType: small.contentType, cacheControl: IMAGE_CACHE })
    if (uploadError) { setError('Logo upload failed: ' + uploadError.message); setUploadingLogo(false); return }
    const { data: { publicUrl } } = supabase.storage.from('org-logos').getPublicUrl(fileName)
    const { error: updateError } = await supabase
      .from('organizations').update({ logo_url: publicUrl }).eq('id', org.id)
    if (updateError) { setError('Failed to save logo URL'); setUploadingLogo(false); return }
    setOrg({ ...org, logo_url: publicUrl })
    setUploadingLogo(false)
    setSuccess('Logo uploaded successfully!')
    setTimeout(() => setSuccess(''), 3000)
  }

  async function handleSave() {
    setSaving(true)
    setError('')
    setSuccess('')
    const { error } = await supabase.from('organizations').update({
      name: org.name, description: org.description, website: org.website,
      phone: org.phone, email: org.email, instagram: org.instagram,
      facebook: org.facebook, ical_feed_url: org.ical_feed_url,banner_url: org.banner_url || null,
    }).eq('id', org.id)
    if (error) { setError(error.message); setSaving(false); return }
    if (org.ical_feed_url) {
      try {
        const importRes = await authFetch('/api/import-ical', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feedUrl: org.ical_feed_url, organization: org.name })
        })
        const importData = await importRes.json()
        if (importData.error) {
          setSuccess(`Profile saved! Note: Calendar sync had an issue — ${importData.error}`)
        } else {
          setSuccess(`Profile saved! ${importData.imported} new events imported, ${importData.skipped} already existed.`)
        }
      } catch { setSuccess('Profile saved! Calendar sync will retry shortly.') }
    } else { setSuccess('Profile saved successfully!') }
    setSaving(false)
    setTimeout(() => setSuccess(''), 5000)
  }
  async function handleEventImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) { setEventError('Image must be under 5MB'); return }
    setEventImageUploading(true)
    const small = await shrinkImage(file, 1400)
    const ext = small.ext
    const fileName = `${Date.now()}.${ext}`
    const { error: uploadError } = await supabase.storage
      .from('event-images').upload(fileName, small.file, { upsert: true, contentType: small.contentType, cacheControl: IMAGE_CACHE })
    if (uploadError) { setEventError('Upload failed'); setEventImageUploading(false); return }
    const { data: { publicUrl } } = supabase.storage.from('event-images').getPublicUrl(fileName)
    setEventImageUrl(publicUrl)
    setEventImageUploading(false)
  }
async function handleBannerUpload(e: React.ChangeEvent<HTMLInputElement>) {
  const file = e.target.files?.[0]
  if (!file) return
  if (file.size > 5 * 1024 * 1024) { setError('Banner must be under 5MB'); return }
  setUploadingBanner(true)
  setError('')
  const small = await shrinkImage(file, 1600)   // a wide banner, not a logo
  const ext = small.ext
  const fileName = `banner-${org.id}.${ext}`
  const { error: uploadError } = await supabase.storage
    .from('org-logos').upload(fileName, small.file, { upsert: true, contentType: small.contentType, cacheControl: IMAGE_CACHE })
  if (uploadError) { setError('Banner upload failed: ' + uploadError.message); setUploadingBanner(false); return }
  const { data: { publicUrl } } = supabase.storage.from('org-logos').getPublicUrl(fileName)
  const { error: updateError } = await supabase
    .from('organizations').update({ banner_url: publicUrl }).eq('id', org.id)
  if (updateError) { setError('Failed to save banner'); setUploadingBanner(false); return }
  setOrg({ ...org, banner_url: publicUrl })
  setUploadingBanner(false)
  setSuccess('Banner uploaded successfully!')
  setTimeout(() => setSuccess(''), 3000)
}
  async function handleContactAdmin() {
    if (!contactSubject || !contactMessage) return
    setContactSending(true)
    await authFetch('/api/org/contact-admin', {
      method: 'POST',
      body: JSON.stringify({ subject: contactSubject, message: contactMessage }),
    })
    setContactSending(false)
    setContactSent(true)
    setTimeout(() => {
      setShowContactModal(false)
      setContactSubject('')
      setContactMessage('')
      setContactSent(false)
    }, 2000)
  }
  async function handleLogout() {
    await supabase.auth.signOut()
    router.push('/')
  }

  const inputStyle = {
    width: '100%', border: '1.5px solid #e5e7eb', borderRadius: '8px',
    padding: '10px 14px', fontFamily: 'var(--font-sans), system-ui, sans-serif', fontSize: '13px',
    color: '#1f2937', outline: 'none', background: 'white', marginBottom: '8px',
    boxSizing: 'border-box' as const
  }
  const labelStyle = {
    display: 'block', fontSize: '11px', fontWeight: 700, color: '#374151',
    marginBottom: '4px', textTransform: 'uppercase' as const, letterSpacing: '0.8px'
  }

  function statusBadge(status: string) {
    const styles: Record<string, { bg: string; color: string; label: string }> = {
      approved: { bg: '#f0fdf4', color: '#16803c', label: 'Approved' },
      pending: { bg: '#fffbeb', color: '#b45309', label: 'Pending' },
      rejected: { bg: '#fee2e2', color: '#dc2626', label: 'Rejected' },
      unpublished: { bg: '#f3f4f6', color: '#6b7280', label: 'Unpublished' },
    }
    const s = styles[status] || styles.pending
    return (
      <span style={{ background: s.bg, color: s.color, borderRadius: '999px', padding: '2px 10px', fontSize: '11px', fontWeight: 700 }}>
        {s.label}
      </span>
    )
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', background: '#fafaf8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-sans), system-ui, sans-serif', color: '#9ca3af' }}>
      Loading…
    </div>
  )

  return (
    <div style={{ minHeight: '100vh', background: '#fafaf8', fontFamily: 'var(--font-sans), system-ui, sans-serif' }}>
<OrgHeader
  rightSlot={
    <div style={{ display: 'flex', gap: '8px' }}>
      <button onClick={() => setShowContactModal(true)}
        style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
        Contact Admin
      </button>
      <button onClick={() => router.push('/')}
        style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
        ← Calendar
      </button>
      <button onClick={handleLogout}
        style={{ background: 'transparent', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.3)', padding: '6px 14px', borderRadius: '999px', fontSize: '12px', cursor: 'pointer' }}>
        Log Out
      </button>
    </div>
  }
/>

      <div style={{ maxWidth: '640px', margin: '0 auto', padding: '40px 24px 80px' }}>
        <div style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', padding: '24px 32px 20px', marginBottom: '8px' }}>
  <p style={{ fontSize: '11px', fontWeight: 600, color: '#767e8a', textTransform: 'uppercase', letterSpacing: '0.8px', margin: '0 0 6px' }}>
    Organization Dashboard
  </p>
  <h1 style={{ fontSize: '24px', fontWeight: 500, color: '#1a1a1a', margin: '0 0 4px' }}>
    {org.name}
  </h1>
  <p style={{ fontSize: '13px', color: '#767e8a', margin: 0 }}>
    Manage your profile and events.{' '}
    <a href="#profile" style={{ color: '#1a3d2b', fontWeight: 500 }}>Edit profile ↓</a>
  </p>
</div>

        {error && (
          <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px', color: '#dc2626' }}>
            ⚠️ {error}
          </div>
        )}
        {success && (
          <div style={{ background: '#f0fdf4', borderRadius: '8px', padding: '12px 16px', marginBottom: '16px', fontSize: '13px', color: '#16803c' }}>
            ✅ {success}
          </div>
        )}

        {/* Your Events */}
        <div style={{ background: 'white', borderRadius: '12px', border: '1.5px solid #e5e7eb', overflow: 'hidden', marginBottom: '24px' }}>
          <div style={{ padding: '20px 24px 16px', borderBottom: '1.5px solid #f3f4f6', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', margin: 0 }}>Your Events</h2>
              <p style={{ fontSize: '13px', color: '#9ca3af', margin: '2px 0 0' }}>
                {events.length} event{events.length !== 1 ? 's' : ''}
              </p>
            </div>
            <button onClick={openAddEvent}
              style={{ background: '#1a3d2b', color: 'white', border: 'none', padding: '8px 18px', borderRadius: '999px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
              + Add Event
            </button>
          </div>

          {eventsLoading ? (
            <div style={{ padding: '32px', textAlign: 'center', color: '#9ca3af', fontSize: '13px' }}>Loading events…</div>
          ) : events.length === 0 ? (
            <div style={{ padding: '40px 24px', textAlign: 'center' }}>
              <div style={{ fontSize: '32px', marginBottom: '8px' }}>📭</div>
              <div style={{ fontSize: '14px', color: '#6b7280', marginBottom: '4px' }}>No events yet</div>
              <div style={{ fontSize: '13px', color: '#9ca3af' }}>Click "+ Add Event" to post your first event.</div>
            </div>
          ) : (
            <div>
              {events.map((event, i) => (
                <div key={event.id} style={{ padding: '16px 24px', borderBottom: i < events.length - 1 ? '1px solid #f3f4f6' : 'none', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
  <span style={{ fontWeight: 600, fontSize: '14px', color: '#1f2937' }}>{event.title}</span>
  {statusBadge(event.status)}
</div>
{event.status === 'unpublished' && event.unpublished_note && (
  <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '4px', background: '#f3f4f6', borderRadius: '6px', padding: '6px 10px' }}>
    💬 <em>Admin note: {event.unpublished_note}</em>
  </div>
)}
{event.status === 'rejected' && event.rejected_note && (
  <div style={{ fontSize: '12px', color: '#dc2626', marginTop: '4px', background: '#fee2e2', borderRadius: '6px', padding: '6px 10px' }}>
    💬 <em>Admin note: {event.rejected_note}</em>
  </div>
)}
                    <div style={{ fontSize: '12px', color: '#6b7280' }}>
                      {event.date}{event.time ? ` · ${event.time}` : ''}{event.location ? ` · ${event.location}` : ''}
                    </div>
                    {event.category && (
                      <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px' }}>{event.category}</div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                    {event.status !== 'unpublished' && (
                      <button onClick={() => openEditEvent(event)}
                        style={{ background: '#f3f4f6', color: '#374151', border: 'none', padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                        Edit
                      </button>
                    )}
                    <button onClick={() => openDuplicateEvent(event)}
                      style={{ background: '#f3f4f6', color: '#374151', border: 'none', padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                      Copy
                    </button>
                    {deleteConfirmId === event.id ? (
                      <>
                        <button onClick={() => handleDeleteEvent(event.id)}
                          style={{ background: '#fee2e2', color: '#dc2626', border: 'none', padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>
                          Confirm
                        </button>
                        <button onClick={() => setDeleteConfirmId(null)}
                          style={{ background: '#f3f4f6', color: '#6b7280', border: 'none', padding: '5px 10px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer' }}>
                          ✕
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setDeleteConfirmId(event.id)}
                        style={{ background: '#f3f4f6', color: '#dc2626', border: 'none', padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Connect Calendar */}
        <div style={{ background: 'white', borderRadius: '12px', padding: '24px', marginBottom: '24px', border: '2px solid #1a3d2b' }}>
          <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#1a3d2b', marginBottom: '4px' }}>Connect Your Calendar</h2>
          <p style={{ fontSize: '13px', color: '#6b7280', marginBottom: '16px' }}>Paste your iCal feed URL and your events will automatically appear on the Townstir calendar.</p>
          <label style={labelStyle}>iCal Feed URL</label>
          <input style={inputStyle} placeholder="https://calendar.google.com/calendar/ical/..."
            value={org.ical_feed_url || ''}
            onChange={e => setOrg({ ...org, ical_feed_url: e.target.value })} />
          <div style={{ fontSize: '12px', color: '#9ca3af' }}>
            Google Calendar: Settings → your calendar → Integrate calendar → copy iCal link
          </div>
        </div>
{/* CSV Import */}
<div style={{ background: 'white', borderRadius: '12px', padding: '24px', marginBottom: '24px', border: '1.5px solid #e5e7eb' }}>
  <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', marginBottom: '4px' }}>Import Events from CSV</h2>
  <p style={{ fontSize: '13px', color: '#6b7280', marginBottom: '16px' }}>
    No iCal feed? Export your events from Google Sheets, Squarespace, or any spreadsheet as a CSV file and upload it here. Events will be auto-categorized and sent for review.
  </p>
  <label style={{ display: 'inline-block', background: csvImporting ? '#f3f4f6' : '#1a3d2b', color: csvImporting ? '#9ca3af' : 'white', padding: '9px 20px', borderRadius: '999px', fontSize: '13px', fontWeight: 600, cursor: csvImporting ? 'not-allowed' : 'pointer' }}>
    {csvImporting ? 'Importing…' : '↑ Upload CSV File'}
    <input type="file" accept=".csv" style={{ display: 'none' }} disabled={csvImporting}
      onChange={async e => {
        const file = e.target.files?.[0]
        if (!file) return
        setCsvImporting(true)
        setCsvResult(null)
        const text = await file.text()
        try {
          const res = await authFetch('/api/import-csv', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ csvText: text, organization: org.name, town: org.town })
          })
          const data = await res.json()
          setCsvResult(data)
        } catch {
          setCsvResult({ error: 'Upload failed. Please try again.' })
        }
        setCsvImporting(false)
        e.target.value = ''
      }}
    />
  </label>
  {csvResult && (
    <div style={{ marginTop: '12px', padding: '12px 16px', borderRadius: '8px', fontSize: '13px', background: csvResult.error ? '#fee2e2' : '#f0fdf4', color: csvResult.error ? '#dc2626' : '#16803c' }}>
      {csvResult.error ? `⚠️ ${csvResult.error}` : `✅ ${csvResult.imported} events imported, ${csvResult.skipped} skipped, ${csvResult.errors} errors out of ${csvResult.total} rows.`}
    </div>
  )}
  <p style={{ fontSize: '11px', color: '#9ca3af', marginTop: '10px' }}>
    Accepted columns: Title, Date, Time, End Time, Location, Address, Description, Cost, Website, Age. Column names are flexible.
  </p>
</div>
        {/* Organization Profile */}
        <div style={{ background: 'white', borderRadius: '12px', padding: '24px', marginBottom: '24px', border: '1.5px solid #e5e7eb' }}>
          <h2 id="profile" style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', marginBottom: '16px' }}>Organization Profile</h2>
          <label style={labelStyle}>Organization Name</label>
          <input style={inputStyle} value={org.name || ''} onChange={e => setOrg({ ...org, name: e.target.value })} />
          <label style={labelStyle}>Description</label>
          <textarea style={{ ...inputStyle, minHeight: '80px', resize: 'vertical' }}
            value={org.description || ''} onChange={e => setOrg({ ...org, description: e.target.value })} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={labelStyle}>Website</label>
              <input style={inputStyle} placeholder="https://yourorg.org" value={org.website || ''} onChange={e => setOrg({ ...org, website: e.target.value })} />
            </div>
            <div>
              <label style={labelStyle}>Phone</label>
              <input style={inputStyle} placeholder="415-555-1234" value={org.phone || ''} onChange={e => setOrg({ ...org, phone: e.target.value })} />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={labelStyle}>Instagram</label>
              <input style={inputStyle} placeholder="@yourorg" value={org.instagram || ''} onChange={e => setOrg({ ...org, instagram: e.target.value })} />
            </div>
            <div>
              <label style={labelStyle}>Facebook</label>
              <input style={inputStyle} placeholder="facebook.com/yourorg" value={org.facebook || ''} onChange={e => setOrg({ ...org, facebook: e.target.value })} />
            </div>
          </div>
{/* Banner Image */}
<div style={{ borderTop: '1px solid #f3f4f6', marginTop: '20px', paddingTop: '20px' }}>
  <label style={labelStyle}>Banner Image <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#6b7280' }}>(optional)</span></label>
  <p style={{ fontSize: '13px', color: '#6b7280', marginBottom: '12px' }}>Wide photo for your org profile page. JPG or PNG, under 5MB.</p>
  {org.banner_url ? (
    <div style={{ marginBottom: '12px' }}>
      <img src={org.banner_url} alt="Banner preview" style={{ width: '100%', height: '120px', objectFit: 'cover', borderRadius: '8px', marginBottom: '8px' }} />
      <button onClick={() => setOrg({ ...org, banner_url: '' })}
        style={{ background: 'white', color: '#dc2626', border: '1.5px solid #dc2626', padding: '5px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
        Remove banner
      </button>
    </div>
  ) : (
    <label style={{ display: 'block', marginBottom: '12px', cursor: 'pointer' }}>
      <div style={{ border: '1.5px dashed #e5e7eb', borderRadius: '8px', padding: '20px', textAlign: 'center' as const, background: '#f9fafb' }}>
        <div style={{ fontSize: '13px', fontWeight: 600, color: '#374151', marginBottom: '2px' }}>
          {uploadingBanner ? 'Uploading…' : 'Click to upload a banner photo'}
        </div>
        <div style={{ fontSize: '11px', color: '#6b7280' }}>JPG or PNG · Max 5MB · Landscape works best</div>
      </div>
      <input type="file" accept="image/*" onChange={handleBannerUpload} style={{ display: 'none' }} disabled={uploadingBanner} />
    </label>
  )}
</div>
          {/* Logo */}
          <div style={{ borderTop: '1px solid #f3f4f6', marginTop: '20px', paddingTop: '20px' }}>
            <label style={labelStyle}>Organization Logo <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#9ca3af' }}>(optional)</span></label>
            <p style={{ fontSize: '13px', color: '#6b7280', marginBottom: '12px' }}>PNG or JPG, under 2MB. Appears on your events and profile.</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: '#f3f4f6', border: '2px solid #e5e7eb', overflow: 'hidden', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {org.logo_url ? (
                  <img src={org.logo_url} alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'contain', padding: '4px' }} />
                ) : (
                  <span style={{ fontSize: '22px' }}>🏢</span>
                )}
              </div>
              <div>
                <label style={{ display: 'inline-block', background: '#f3f4f6', color: '#374151', padding: '7px 16px', borderRadius: '999px', fontSize: '13px', fontWeight: 600, cursor: 'pointer', border: '1.5px solid #e5e7eb' }}>
                  {uploadingLogo ? 'Uploading…' : org.logo_url ? 'Change Logo' : 'Upload Logo'}
                  <input type="file" accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} disabled={uploadingLogo} />
                </label>
                {org.logo_url && <p style={{ fontSize: '12px', color: '#9ca3af', marginTop: '6px' }}>Logo uploaded ✓</p>}
              </div>
            </div>
          </div>
        </div>

        <button onClick={handleSave} disabled={saving}
          style={{ width: '100%', background: '#1a3d2b', color: 'white', border: 'none', padding: '14px', borderRadius: '999px', fontSize: '15px', fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.7 : 1 }}>
          {saving ? 'Saving…' : '✓ Save Profile'}
        </button>
           {/* Contact Admin Modal */}
      {showContactModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          <div style={{ background: 'white', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '480px' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#1f2937', marginBottom: '4px' }}>
              ✉️ Contact Townstir
            </h3>
            <p style={{ fontSize: '13px', color: '#9ca3af', marginBottom: '16px' }}>
              Have a question or need help? Send us a message and we'll get back to you.
            </p>
            {contactSent ? (
              <div style={{ textAlign: 'center', padding: '20px', fontSize: '15px', color: '#16803c', fontWeight: 700 }}>
                ✅ Message sent!
              </div>
            ) : (
              <>
                <label style={labelStyle}>Subject</label>
                <input
                  style={{ ...inputStyle, marginBottom: '12px' }}
                  placeholder="e.g. Question about my listing"
                  value={contactSubject}
                  onChange={e => setContactSubject(e.target.value)}
                />
                <label style={labelStyle}>Message</label>
                <textarea
                  placeholder="Write your message here…"
                  value={contactMessage}
                  onChange={e => setContactMessage(e.target.value)}
                  style={{ width: '100%', border: '1.5px solid #e5e7eb', borderRadius: '8px', padding: '10px 12px', fontSize: '13px', fontFamily: 'var(--font-sans), system-ui, sans-serif', outline: 'none', minHeight: '120px', resize: 'vertical', boxSizing: 'border-box' as const, marginBottom: '16px' }}
                />
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button onClick={() => { setShowContactModal(false); setContactSubject(''); setContactMessage('') }}
                    style={{ flex: 1, background: '#f3f4f6', color: '#374151', border: 'none', padding: '11px', borderRadius: '999px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}>
                    Cancel
                  </button>
                  <button onClick={handleContactAdmin} disabled={contactSending || !contactSubject || !contactMessage}
                    style={{ flex: 2, background: '#1a3d2b', color: 'white', border: 'none', padding: '11px', borderRadius: '999px', fontSize: '14px', fontWeight: 700, cursor: contactSending ? 'not-allowed' : 'pointer', opacity: contactSending || !contactSubject || !contactMessage ? 0.7 : 1 }}>
                    {contactSending ? 'Sending…' : 'Send Message'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      </div>

      {/* Event Modal */}
      {showEventModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '40px 16px', overflowY: 'auto' }}>
          <div style={{ background: 'white', borderRadius: '16px', width: '100%', maxWidth: '560px', padding: '28px', position: 'relative' }}>
            <button onClick={() => setShowEventModal(false)}
              style={{ position: 'absolute', top: '16px', right: '16px', background: '#f3f4f6', border: 'none', borderRadius: '50%', width: '32px', height: '32px', fontSize: '16px', cursor: 'pointer', color: '#6b7280' }}>
              ✕
            </button>
            <h2 style={{ fontSize: '18px', fontWeight: 700, color: '#1f2937', marginBottom: '20px' }}>
              {editingEvent ? 'Edit Event' : 'Add Event'}
            </h2>

            {eventError && (
              <div style={{ background: '#fee2e2', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', color: '#dc2626' }}>
                ⚠️ {eventError}
              </div>
            )}

            <label style={labelStyle}>Title *</label>
            <input style={inputStyle} value={eventForm.title || ''} onChange={e => setEventForm({ ...eventForm, title: e.target.value })} />

            <label style={labelStyle}>Date *</label>
            <input type="date" style={inputStyle} value={eventForm.date || ''} onChange={e => setEventForm({ ...eventForm, date: e.target.value })}
  onFocus={e => e.target.showPicker?.()} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={labelStyle}>Start Time</label>
                <select style={inputStyle} value={eventForm.time || ''} onChange={e => setEventForm({ ...eventForm, time: e.target.value })}>
                  <option value=''>Select time…</option>
                  {timeSlots.map(slot => {
                    const [value, label] = slot.split('|')
                    return <option key={value} value={value}>{label}</option>
                  })}
                </select>
              </div>
              <div>
                <label style={labelStyle}>End Time</label>
                <select style={inputStyle} value={eventForm.end_time || ''} onChange={e => setEventForm({ ...eventForm, end_time: e.target.value })}>
                  <option value=''>No end time…</option>
                  {timeSlots.map(slot => {
                    const [value, label] = slot.split('|')
                    return <option key={value} value={value}>{label}</option>
                  })}
                </select>
              </div>
            </div>

                        <label style={labelStyle}>Location / Venue Name</label>
            <input
              ref={locationInputRef}
              style={inputStyle}
              placeholder="e.g. Mill Valley Community Center"
              value={eventForm.location || ''}
              onChange={e => setEventForm({ ...eventForm, location: e.target.value })} />
            <div style={{ fontSize: '11px', color: '#9ca3af', marginBottom: '8px', marginTop: '-4px' }}>
              Start typing to auto-fill the address below.
            </div>

            <label style={labelStyle}>Address</label>
            <input style={inputStyle} placeholder="e.g. 180 Camino Alto, Mill Valley, CA" value={eventForm.address || ''} onChange={e => setEventForm({ ...eventForm, address: e.target.value })} />

            <label style={labelStyle}>Category * <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#9ca3af' }}>(choose all that apply)</span></label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '8px' }}>
              {CATEGORIES.map(cat => {
  const isActive = (eventForm.category || '').split(',').map((c: string) => c.trim()).includes(cat.value)
  return (
    <label key={cat.value}
      style={{ display: 'block', padding: '11px 14px', borderRadius: '8px', border: `1.5px solid ${isActive ? '#1a3d2b' : '#e5e7eb'}`, background: isActive ? '#f0fdf4' : 'white', cursor: 'pointer', transition: 'all 0.18s' }}>
      <input type="checkbox" checked={isActive}
        onChange={() => {
          const current = (eventForm.category || '').split(',').map((c: string) => c.trim()).filter(Boolean)
          const updated = isActive ? current.filter((c: string) => c !== cat.value) : [...current, cat.value]
          setEventForm({ ...eventForm, category: updated.join(',') })
        }}
        style={{ display: 'none' }} />
      <div style={{ fontSize: '13px', fontWeight: 700, color: isActive ? '#1a3d2b' : '#1f2937', marginBottom: '2px' }}>{cat.label}</div>
      <div style={{ fontSize: '11px', color: isActive ? '#16a34a' : '#9ca3af' }}>{cat.ex}</div>
    </label>
  )
})}
            </div>

            <label style={labelStyle}>Description</label>
            <textarea style={{ ...inputStyle, minHeight: '80px', resize: 'vertical' }}
              value={eventForm.description || ''} onChange={e => setEventForm({ ...eventForm, description: e.target.value })} />

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={labelStyle}>Cost</label>
                <input style={inputStyle} placeholder="Free / $10 / Suggested donation" value={eventForm.cost || ''} onChange={e => setEventForm({ ...eventForm, cost: e.target.value })} />
              </div>
              <div>
                <label style={labelStyle}>Age</label>
                <input style={inputStyle} placeholder="All ages / 21+ / Kids" value={eventForm.age || ''} onChange={e => setEventForm({ ...eventForm, age: e.target.value })} />
              </div>
            </div>

            <label style={labelStyle}>Website</label>
            <input style={inputStyle} placeholder="https://..." value={eventForm.website || ''} onChange={e => setEventForm({ ...eventForm, website: e.target.value })} />

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', margin: '-4px 0 16px', fontSize: '13px', color: org?.email ? '#374151' : '#9ca3af', cursor: org?.email ? 'pointer' : 'not-allowed' }}>
              <input type="checkbox" disabled={!org?.email}
                checked={!!eventForm.contact_email}
                onChange={e => setEventForm({ ...eventForm, contact_email: e.target.checked ? org.email : null })}
                style={{ marginTop: '2px', flexShrink: 0 }} />
              <span>
                {org?.email
                  ? <>Show {org.email} on the event page so people can contact you with questions</>
                  : <>Add an email to your profile to show it on the event page</>}
              </span>
            </label>

            <label style={labelStyle}>Online Meeting Link (optional)</label>
            <input style={inputStyle} placeholder="https://zoom.us/..." value={eventForm.meeting_link || ''} onChange={e => setEventForm({ ...eventForm, meeting_link: e.target.value })} />

            <label style={labelStyle}>Tags</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' }}>
              {[
                { value: 'free',     label: 'Free' },
{ value: 'family',   label: 'Family-Friendly' },
{ value: 'wellness', label: 'Health & Wellness' },
{ value: 'reg',      label: 'Reg. Required' },
{ value: 'music',    label: 'Live Music' },
              ].map(tag => {
                const selected = (eventForm.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean).includes(tag.value)
                return (
                  <button key={tag.value} type="button"
                    onClick={() => {
                      const current = (eventForm.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean)
                      const updated = selected ? current.filter((t: string) => t !== tag.value) : [...current, tag.value]
                      setEventForm({ ...eventForm, tags: updated.join(', ') })
                    }}
                    style={{ padding: '6px 14px', borderRadius: '999px', border: `1.5px solid ${selected ? '#1a3d2b' : '#e5e7eb'}`, background: selected ? '#1a3d2b' : 'white', color: selected ? 'white' : '#374151', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                    {tag.label}
                  </button>
                )
              })}
            </div>
   <label style={labelStyle}>Event Photo <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#9ca3af' }}>(optional)</span></label>
            {eventImageUrl ? (
              <div style={{ marginBottom: '16px' }}>
                <img src={eventImageUrl} alt="Preview" style={{ width: '100%', maxHeight: '160px', objectFit: 'cover', borderRadius: '8px', marginBottom: '8px' }} />
                <button onClick={() => setEventImageUrl('')}
                  style={{ background: 'white', color: '#dc2626', border: '1.5px solid #dc2626', padding: '5px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                  Remove photo
                </button>
              </div>
            ) : (
              <label style={{ display: 'block', marginBottom: '16px', cursor: 'pointer' }}>
                <div style={{ border: '1.5px dashed #e5e7eb', borderRadius: '8px', padding: '16px', textAlign: 'center' as const, background: '#f9fafb' }}>
                  <div style={{ border: '1.5px dashed #e5e7eb', borderRadius: '8px', padding: '20px', textAlign: 'center' as const, background: '#f9fafb' }}>
                  <div style={{ width: '48px', height: '48px', borderRadius: '12px', border: '1.5px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 8px', background: 'white' }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                  </div>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: '#374151', marginBottom: '2px' }}>
                    {eventImageUploading ? 'Uploading…' : 'Click to upload a photo'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#9ca3af' }}>JPG, PNG or WebP · Max 5MB</div>
                </div>
                </div>
                <input type="file" accept="image/*" onChange={handleEventImageUpload} style={{ display: 'none' }} disabled={eventImageUploading} />
              </label>
            )}

            <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
              <button onClick={() => setShowEventModal(false)}
            
                style={{ flex: 1, background: '#f3f4f6', color: '#374151', border: 'none', padding: '12px', borderRadius: '999px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={handleSaveEvent} disabled={eventSaving}
                style={{ flex: 2, background: '#1a3d2b', color: 'white', border: 'none', padding: '12px', borderRadius: '999px', fontSize: '14px', fontWeight: 700, cursor: eventSaving ? 'not-allowed' : 'pointer', opacity: eventSaving ? 0.7 : 1 }}>
                {eventSaving ? 'Saving…' : editingEvent ? 'Save Changes' : 'Add Event'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}