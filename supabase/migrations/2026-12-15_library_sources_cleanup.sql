-- Library sources cleanup (Dec 15, 2026). Run in Supabase → SQL Editor as is —
-- no changes needed. Safe to re-run.
--
-- 1. San Rafael Public Library: source 10 was named "Pickleweed Library" but reads the
--    whole San Rafael library system's feed (all branches), so 169 events were credited
--    to Pickleweed. Source 110 ("San Rafael Public Library", srpubliclibrary.org/?ical=1)
--    is an empty duplicate. → Remove 110, rename 10 and its events.
-- 2. San Anselmo Library: source 47 read the whole town calendar with AI. The town's
--    "Library Calendar" feed (catID 22) is already connected as source 113 but named
--    "San Anselmo Volunteer Program". → Rename 113 + its events to San Anselmo Library,
--    move 47's events onto it, stop the AI source.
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
-- The feed is already connected as source 113, but under the wrong name
-- ("San Anselmo Volunteer Program": Discover picked the town's busiest calendar for
-- that org — fixed in code Dec 15). Rename it and its events to San Anselmo Library.
update public.events e
   set organization = 'San Anselmo Library'
 where e.organization = 'San Anselmo Volunteer Program'
   and exists (select 1 from public.event_sources es where es.event_id = e.id and es.source_id = 113);
update public.ical_feeds
   set organization = 'San Anselmo Library'
 where id = (select legacy_feed_id from public.sources where id = 113);
update public.sources
   set organization = 'San Anselmo Library',
       note = 'Library Calendar feed (town calendar). Was listed as San Anselmo Volunteer Program; renamed Dec 15.'
 where id = 113;

-- The AI source's events move to the feed source, so they aren't listed twice.
select public.move_event_sources(47, 113)
 where exists (select 1 from public.sources where id = 47);

-- Stop the AI source (keep the organization and its events).
update public.organizations
   set website = coalesce(website, 'https://www.sananselmo.gov'), website_url = null, extra_urls = '{}'
 where lower(name) = 'san anselmo library';
delete from public.source_pages where source_id = 47;
delete from public.sources where id = 47;

commit;

-- Check (run after): source 10 = San Rafael Public Library, 113 = San Anselmo Library;
-- no 110, no 47.
--   select id, town, organization, method from sources where id in (10, 110, 47, 113);
