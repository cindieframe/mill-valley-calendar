-- Sources, part 2a (Dec 13, 2026) — see project doc "Plan — one Sources page".
-- Run in Supabase → SQL Editor BEFORE deploying the part 2a code. Safe to re-run.
begin;

-- What the source last said about an event (title, date, time, end_time,
-- description). On the next sync, a field is updated from the source only if
-- the event still matches this — i.e. nobody edited it in Admin.
alter table public.event_sources add column if not exists snapshot jsonb;

-- Cancelled by the source (e.g. the library's "Canceled: …" titles). The event
-- stays visible with a Cancelled label until its date passes; it isn't deleted.
alter table public.events add column if not exists cancelled_at timestamptz;

-- Finding a source's existing events by date quickly (duplicate matching).
create index if not exists events_town_date_idx on public.events (town, date);

commit;
