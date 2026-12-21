import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '../../../lib/adminAuth'
import { supabaseAdmin as db } from '../../../lib/supabaseAdmin'
import { loadTownDirectory, locateAddress } from '../../../lib/approval'
import { readHappyHour, cleanItem, type HappyHourItem } from '../../../lib/happyHours'
import { PROMO_NOTE } from '../../../lib/moderation'

export const maxDuration = 120

// Admin → Happy hours (Dec 17, 2026). One route, by action:
//   list   { town }                  the town's places and their happy hours
//   places { town }                  find bars, restaurants, breweries, wineries (Google) and
//                                    add the new ones to the list as "to check" (Dec 21)
//   find   { placeId | website, name, town }  read the place's website — preview, saves nothing
//   save   { place, items }          save (replaces that place's happy hours)
//   mark   { placeId, state }        'not_bar' (café, bakery…) or back to 'to_check'
//   delete { placeId }               remove a saved place and its happy hours
//   seeds  {}                        drink/food specials rejected from event sources (to add by hand)

const KINDS = ['bars', 'restaurants', 'breweries', 'wineries']

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request)
  if (auth.response) return auth.response
  const body = await request.json().catch(() => ({}))
  const apiKey = process.env.GOOGLE_PLACES_API_KEY

  switch (body.action) {
    case 'list': {
      const { data, error } = await db.from('hh_places')
        .select('id, name, town, address, website, google_place_id, read_url, last_checked_at, note, state, kinds, happy_hours(id, days, start_time, end_time, deal, tags, status)')
        .eq('town', String(body.town || '')).order('name')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ places: data || [] })
    }

    case 'places': {
      if (!apiKey) return NextResponse.json({ error: 'Google Places key not set' }, { status: 500 })
      const town = String(body.town || '').trim()
      if (!town) return NextResponse.json({ error: 'Pick a town' }, { status: 400 })
      const directory = await loadTownDirectory()
      const seen = new Map<string, { placeId: string; name: string; address: string; types: string[] }>()
      let failure: string | null = null
      await Promise.all(KINDS.map(async kind => {
        const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(`${kind} in ${town}, CA`)}&key=${apiKey}`
        try {
          const data = await (await fetch(url, { signal: AbortSignal.timeout(15000) })).json()
          if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') { failure = data.status; return }
          for (const r of data.results || []) {
            if (r.business_status && r.business_status !== 'OPERATIONAL') continue
            // Only places Townstir files under this town (its own name, a nearby place, or zip).
            if (locateAddress(directory, r.formatted_address).town !== town) continue
            if (!seen.has(r.place_id)) seen.set(r.place_id, { placeId: r.place_id, name: r.name, address: r.formatted_address, types: r.types || [] })
          }
        } catch { failure = 'request failed' }
      }))
      // Keep every place on the town's permanent list; only new ones are added.
      const { data: known, error: knownError } = await db.from('hh_places').select('google_place_id, name').eq('town', town)
      if (knownError) return NextResponse.json({ error: knownError.message }, { status: 500 })
      const ids = new Set((known || []).map(k => k.google_place_id).filter(Boolean))
      const names = new Set((known || []).map(k => k.name.toLowerCase()))
      const fresh: { name: string; town: string; address: string; google_place_id: string; kinds: string[]; state: string }[] = []
      for (const p of seen.values()) {
        if (ids.has(p.placeId) || names.has(p.name.toLowerCase())) continue
        names.add(p.name.toLowerCase())
        fresh.push({ name: p.name, town, address: p.address, google_place_id: p.placeId, kinds: p.types.filter(t => ['bar', 'restaurant', 'cafe', 'bakery', 'night_club', 'liquor_store', 'meal_takeaway'].includes(t)), state: 'to_check' })
      }
      if (fresh.length) {
        const { error } = await db.from('hh_places').upsert(fresh, { onConflict: 'google_place_id', ignoreDuplicates: true })
        if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      }
      return NextResponse.json({ found: seen.size, added: fresh.length, failure })
    }

    case 'find': {
      let website = String(body.website || '').trim()
      let name = String(body.name || '').trim()
      let address: string | null = body.address || null
      if (body.placeId && apiKey) {
        const url = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(body.placeId)}&fields=name,website,formatted_address&key=${apiKey}`
        const d = (await (await fetch(url, { signal: AbortSignal.timeout(15000) })).json()).result || {}
        website = website || d.website || ''
        name = name || d.name || ''
        address = address || d.formatted_address || null
      }
      const place = { name, town: String(body.town || ''), address, website: website || null, googlePlaceId: body.placeId || null }
      if (!website) return NextResponse.json({ place, readUrl: null, items: [], note: 'No website listed on Google. Add its happy hour by hand.' })
      const read = await readHappyHour({ name, website })
      return NextResponse.json({ place, ...read })
    }

    case 'save': {
      const p = body.place || {}
      const items = (Array.isArray(body.items) ? body.items : []).map(cleanItem).filter((i: HappyHourItem | null): i is HappyHourItem => !!i)
      if (!p.name || !p.town) return NextResponse.json({ error: 'Place name and town are required' }, { status: 400 })
      const row = {
        name: String(p.name).trim(), town: p.town, address: p.address || null, website: p.website || null,
        google_place_id: p.googlePlaceId || null, read_url: p.readUrl || null,
        last_checked_at: new Date().toISOString(), note: items.length ? null : (p.note || 'No happy hour found'), state: 'checked',
      }
      // Same Google place, or same name in the same town → update it.
      let existing: { id: number } | null = null
      if (row.google_place_id) existing = (await db.from('hh_places').select('id').eq('google_place_id', row.google_place_id).maybeSingle()).data
      if (!existing) existing = (await db.from('hh_places').select('id').eq('town', row.town).ilike('name', row.name).maybeSingle()).data
      const saved = existing
        ? await db.from('hh_places').update(row).eq('id', existing.id).select('id').single()
        : await db.from('hh_places').insert(row).select('id').single()
      if (saved.error) return NextResponse.json({ error: saved.error.message }, { status: 500 })
      const placeId = saved.data.id
      await db.from('happy_hours').delete().eq('place_id', placeId)
      if (items.length) {
        const { error } = await db.from('happy_hours').insert(items.map((i: HappyHourItem) => ({ ...i, place_id: placeId })))
        if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      }
      const sent = Array.isArray(body.items) ? body.items.length : 0
      return NextResponse.json({ ok: true, placeId, count: items.length, dropped: sent - items.length })
    }

    case 'mark': {
      const state = String(body.state)
      if (!['not_bar', 'to_check'].includes(state)) return NextResponse.json({ error: 'Unknown state' }, { status: 400 })
      const { error } = await db.from('hh_places').update({ state }).eq('id', Number(body.placeId))
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }

    case 'delete': {
      const { error } = await db.from('hh_places').delete().eq('id', Number(body.placeId))
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }

    case 'seeds': {
      const { data } = await db.from('events').select('id, title, organization, town, description, date')
        .eq('status', 'rejected').eq('rejected_note', PROMO_NOTE).order('date', { ascending: false }).limit(100)
      // One per organization + title.
      const seen = new Set<string>()
      const seeds = (data || []).filter(e => { const k = `${e.organization}|${e.title}`.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
      return NextResponse.json({ seeds })
    }
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
