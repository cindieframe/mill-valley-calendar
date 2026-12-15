-- Marin County Free Library: one source per branch, each reading only its own
-- branch's events (Dec 15, 2026).
--
-- Problem: "Novato Library" (source 102) and "South Novato Library" (105) both read
-- marinlibrary.org/events — the county library's calendar for ALL branches — so every
-- event came in twice, credited to the wrong branch.
-- Fix: the library calendar can be filtered to one branch (?locations=XX), as the
-- Corte Madera source already does. Branch codes (from the calendar's location links):
--   MM Corte Madera · MN Novato · MF Fairfax · MC Civic Center (San Rafael)
--   South Novato: code not found yet → paused until we have it.
--   West Marin branches (Bolinas, Stinson Beach, Point Reyes, Inverness) and
--   Marin City: not in a covered town → not added.
--
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
begin;

-- 1. Novato Library → Novato branch only.
update public.organizations
   set website_url = 'https://marinlibrary.bibliocommons.com/v2/events?locations=MN', extra_urls = '{}'
 where name = 'Novato Library';
update public.sources
   set urls = array['https://marinlibrary.bibliocommons.com/v2/events?locations=MN'], last_error = null
 where id = 102;

-- 2. Corte Madera Library: same address without the tracking code copied with the link.
update public.organizations
   set website_url = 'https://marinlibrary.bibliocommons.com/v2/events?locations=MM'
 where name = 'Corte Madera Library';
update public.sources
   set urls = array['https://marinlibrary.bibliocommons.com/v2/events?locations=MM']
 where id = 39;

-- 3. South Novato Library: paused until its branch code is known.
update public.sources
   set status = 'paused', last_error = 'Paused: needs the South Novato branch filter address (Dec 15).'
 where id = 105;

-- 4. Remove the mis-credited copies: upcoming events listed ONLY by sources 102/105.
--    The branch pages are read again on the next automatic check, so real Novato
--    events come back (pending) with the right library name.
delete from public.events e
 where e.date >= (now() at time zone 'America/Los_Angeles')::date
   and exists (select 1 from public.event_sources es where es.event_id = e.id and es.source_id in (102, 105))
   and not exists (select 1 from public.event_sources es where es.event_id = e.id and es.source_id not in (102, 105));

-- 5. Forget what these pages looked like, so the next check reads each one in full.
delete from public.source_pages where source_id in (39, 102, 105);
update public.sources set last_checked_at = null where id in (39, 102);

-- 6. New branch sources: Fairfax and Civic Center (San Rafael). Read by AI, not trusted
--    (events wait in the Moderation Queue), checked daily like other sources.
insert into public.organizations (name, town, website, website_url, verified, is_aggregator)
select v.name, v.town, 'https://www.marinlibrary.org', v.url, false, false
  from (values
    ('Fairfax Library', 'Fairfax', 'https://marinlibrary.bibliocommons.com/v2/events?locations=MF'),
    ('Civic Center Library', 'San Rafael', 'https://marinlibrary.bibliocommons.com/v2/events?locations=MC')
  ) as v(name, town, url)
 where not exists (select 1 from public.organizations o where lower(o.name) = lower(v.name));

insert into public.sources (town, organization, method, urls, status, is_aggregator)
select v.town, v.name, 'ai_page', array[v.url], 'active', false
  from (values
    ('Fairfax Library', 'Fairfax', 'https://marinlibrary.bibliocommons.com/v2/events?locations=MF'),
    ('Civic Center Library', 'San Rafael', 'https://marinlibrary.bibliocommons.com/v2/events?locations=MC')
  ) as v(name, town, url)
 where not exists (select 1 from public.sources s where s.town = v.town and lower(s.organization) = lower(v.name));

commit;

-- Check (run after): the library sources and their addresses.
--   select id, town, organization, status, urls from sources
--    where array_to_string(urls, ',') ilike '%bibliocommons%' or id in (102, 105) order by id;
