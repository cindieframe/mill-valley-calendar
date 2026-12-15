-- Library sources cleanup (Dec 15, 2026). Run in Supabase → SQL Editor as is —
-- no changes needed. Safe to re-run.
--
-- 1. San Rafael Public Library: source 10 was named "Pickleweed Library" but reads the
--    whole San Rafael library system's feed (all branches), so 169 events were credited
--    to Pickleweed. Source 110 ("San Rafael Public Library", srpubliclibrary.org/?ical=1)
--    is an empty duplicate. → Remove 110, rename 10 and its events.
-- 2. San Anselmo Library: source 47 read the whole town calendar with AI. The town's
--    CivicPlus calendar has its own "Library Calendar" (CID 22) with a free feed.
--    → Switch to that feed; existing events move to it (no duplicates); AI reading stops.
begin;

-- ── 1. San Rafael Public Library ────────────────────────────────────────────
-- The empty duplicate (and its feed row). It lists no events.
delete from public.ical_feeds
 where id = (select legacy_feed_id from public.sources where id = 110);
delete from public.sources where id = 110;

-- Rename source 10, its feed, and the events it lists.
update public.events e
   set organization = 'San Rafael Public Library'
 where e.organization = 'Pickleweed Library'
   and exists (select 1 from public.event_sources es where es.event_id = e.id and es.source_id = 10);
update public.ical_feeds
   set organization = 'San Rafael Public Library'
 where id = (select legacy_feed_id from public.sources where id = 10);
update public.sources
   set organization = 'San Rafael Public Library'
 where id = 10;
insert into public.organizations (name, town, website, verified, is_aggregator)
select 'San Rafael Public Library', 'San Rafael', 'https://srpubliclibrary.org', false, false
 where not exists (select 1 from public.organizations where lower(name) = 'san rafael public library');

-- ── 2. San Anselmo Library → the town's Library Calendar feed ───────────────
insert into public.ical_feeds (url, organization, town, active)
select 'https://www.sananselmo.gov/common/modules/iCalendar/iCalendar.aspx?catID=22&feed=calendar',
       'San Anselmo Library', 'San Anselmo', true
 where not exists (select 1 from public.ical_feeds
                    where url = 'https://www.sananselmo.gov/common/modules/iCalendar/iCalendar.aspx?catID=22&feed=calendar');

insert into public.sources (town, organization, method, urls, status, is_aggregator, legacy_feed_id, trusted, note)
select 'San Anselmo', 'San Anselmo Library', 'ical',
       array['https://www.sananselmo.gov/common/modules/iCalendar/iCalendar.aspx?catID=22&feed=calendar'],
       'active', false, f.id,
       coalesce((select trusted from public.sources where id = 47), false),
       'Switched from reading the town calendar (AI) to the Library Calendar feed — free (Dec 15).'
  from public.ical_feeds f
 where f.url = 'https://www.sananselmo.gov/common/modules/iCalendar/iCalendar.aspx?catID=22&feed=calendar'
   and not exists (select 1 from public.sources s
                    where s.town = 'San Anselmo' and lower(s.organization) = 'san anselmo library' and s.method = 'ical');

-- Existing events move to the feed source, so the first import recognizes them.
select public.move_event_sources(47, (select id from public.sources
  where town = 'San Anselmo' and lower(organization) = 'san anselmo library' and method = 'ical'))
 where exists (select 1 from public.sources where id = 47);

-- Stop the AI source (keep the organization and its events).
update public.organizations
   set website = coalesce(website, 'https://www.sananselmo.gov'), website_url = null, extra_urls = '{}'
 where lower(name) = 'san anselmo library';
delete from public.source_pages where source_id = 47;
delete from public.sources where id = 47;

commit;

-- Check (run after): should list source 10 as San Rafael Public Library, no 110, and
-- San Anselmo Library as a calendar feed.
--   select id, town, organization, method, urls from sources where id in (10, 110, 47)
--      or (town = 'San Anselmo' and organization ilike '%library%');
