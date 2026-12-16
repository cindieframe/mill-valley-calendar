-- Revize calendars (Dec 15, 2026): a free reader for calendars built on Revize
-- (common on small-town government and library sites), and Sausalito Public Library
-- switched to it. See readRevize in app/lib/structuredEvents.ts.
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
begin;

-- 1. New way of reading a source: Revize calendar data.
alter table public.sources drop constraint if exists sources_method_check;
alter table public.sources add constraint sources_method_check
  check (method in ('ical','tribe','squarespace','jsonld','revize','ai_page','email','manual_annual'));

-- 2. Automatic checks read Revize calendars daily, like feeds (free).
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
      and (s.method in ('ical', 'squarespace', 'tribe', 'jsonld', 'revize')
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


-- 3. Sausalito Public Library (source 44): read its Revize calendar data instead of
--    the page (the page loads events with JavaScript, so AI saw only a template).
update public.sources
   set method = 'revize',
       urls = array['https://sausalitolibrary.org/_assets_/plugins/revizeCalendar/calendar_data_handler.php?webspace=sausalitocalibrary&relative_revize_url=//builder1.revize.com&protocol=https:'],
       status = 'active', last_error = null, last_checked_at = null,
       note = 'Revize calendar — read directly, free (Dec 15).'
 where id = 44;
update public.organizations
   set website = coalesce(website, 'https://sausalitolibrary.org'), website_url = null, extra_urls = '{}'
 where name = 'Sausalito Public Library';
delete from public.source_pages where source_id = 44;

commit;
