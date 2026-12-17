-- Venue lookups (Dec 17, 2026): venues named without a town or zip ("Hal Brown Park
-- at Creekside") are looked up once with Google Places and remembered here, so the
-- event is filed in the right town (app/lib/venueLookup.ts). Server only.
-- Run in Supabase → SQL Editor as is. Safe to re-run.
create table if not exists public.venue_lookups (
  query_key    text primary key,          -- venue name, lower case, letters and digits
  query        text not null,             -- as the source wrote it
  address      text,                      -- Google's address; null = not found
  looked_up_at timestamptz not null default now()
);
alter table public.venue_lookups enable row level security;   -- no policies: server only
