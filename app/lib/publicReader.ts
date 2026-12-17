import { createClient } from '@supabase/supabase-js'

// Server-side reads for public pages (Dec 17, 2026). Visitors' browsers can no
// longer read the events table directly (the anon key in the page would let anyone
// download every event in one request); public pages read here, on the server.
//
// This client uses the service role, so the database's own rules don't filter for
// it: EVERY query on events must say .eq('status', 'approved') (or check status)
// before anything reaches a visitor. Never import from a 'use client' file.
export const publicReader = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
)
