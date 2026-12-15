-- Sources, part 4 (Dec 14, 2026): Add source with auto-detect, WordPress events,
-- event data on pages, monthly switch of AI-read sources to free ones.
-- See project doc "Plan — one Sources page" and app/lib/detectSource.ts, sourceAdd.ts.
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
begin;

-- 1. New way of reading a source: schema.org event data on the page (no AI).
alter table public.sources drop constraint if exists sources_method_check;
alter table public.sources add constraint sources_method_check
  check (method in ('ical','tribe','squarespace','jsonld','ai_page','email','manual_annual'));

-- 2. Monthly re-check of AI sources for a free option, and a note shown on the Sources page
--    ("Switched from AI page reading on Dec 20 — free now.").
alter table public.sources add column if not exists last_detected_at timestamptz;
alter table public.sources add column if not exists note text;

-- 3. Automatic checks also read WordPress events and page event data (free, like feeds).
create or replace function public.claim_due_sources(max_count int, ai_mode text default 'all')
returns table (id bigint, town text, organization text, method text, urls text[], is_aggregator boolean, legacy_feed_id bigint)
language sql volatile
set search_path = public
as $$
  with due as (
    select s.id
    from public.sources s
    join public.towns t on t.name = s.town and t.active
    where s.status in ('active', 'seasonal')
      and (s.method in ('ical', 'squarespace', 'tribe', 'jsonld')
           or (s.method = 'ai_page' and ai_mode <> 'none' and (ai_mode = 'all' or not s.is_aggregator)))
      -- 20 minutes' slack keeps a daily check at about the same time each day.
      and (s.last_checked_at is null
           or s.last_checked_at < now() - make_interval(days => public.source_check_days(s.id, s.method, s.check_every_days)) + interval '20 minutes')
      and (s.check_claimed_at is null or s.check_claimed_at < now() - interval '20 minutes')
    order by s.last_checked_at nulls first, s.id
    limit max_count
    for update of s skip locked
  )
  update public.sources s
     set check_claimed_at = now()
    from due
   where s.id = due.id
  returning s.id, s.town, s.organization, s.method, s.urls, s.is_aggregator, s.legacy_feed_id;
$$;

-- 4. Switching a source: its events move to the new source, so the new one
--    recognizes them (same-source matching) instead of adding them again.
create or replace function public.move_event_sources(from_source bigint, to_source bigint)
returns void
language sql volatile
set search_path = public
as $$
  insert into public.event_sources (event_id, source_id, external_uid, last_seen_at)
  select event_id, to_source, null, last_seen_at
  from public.event_sources where source_id = from_source
  on conflict do nothing;
  delete from public.event_sources where source_id = from_source;
$$;

revoke all on function public.claim_due_sources(int, text) from public, anon, authenticated;
revoke all on function public.move_event_sources(bigint, bigint) from public, anon, authenticated;
grant execute on function public.claim_due_sources(int, text) to service_role;
grant execute on function public.move_event_sources(bigint, bigint) to service_role;

commit;
