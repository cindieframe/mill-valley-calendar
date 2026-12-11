-- Speeds up the town calendar pages (app/lib/calendarData.ts):
-- approved events for given towns from today on, ordered by date.
-- Run once in Supabase → SQL Editor. Safe to re-run.
create index if not exists events_calendar_idx
  on events (town, date)
  where status = 'approved';
