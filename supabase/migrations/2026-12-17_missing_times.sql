-- Missing times (Dec 17, 2026): events with no time, or "All day" from an AI page read,
-- get their time from the event's own page (app/lib/eventTimes.ts, run by the
-- automatic checks). This column records that an event was checked, so each event is
-- read once. Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
alter table public.events add column if not exists time_checked_at timestamptz;
-- Pages that couldn't be opened are tried up to 3 times.
alter table public.events add column if not exists time_check_tries smallint not null default 0;
create index if not exists events_time_check_idx on public.events (date)
  where time_checked_at is null and status in ('approved', 'pending');
