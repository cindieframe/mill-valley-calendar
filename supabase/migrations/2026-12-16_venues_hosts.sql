-- Venues, hosts and nearby places on the calendar (Dec 16, 2026).
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
-- Run BEFORE deploying branch venue-host-places (new imports write events.listed_by).
begin;

-- 1. "Listed by": the aggregator (chamber, city calendar) that listed an event put on
--    by someone else. events.organization = the real host (app/lib/eventHost.ts).
alter table public.events add column if not exists listed_by text;

-- 2. The calendar reads the nearby-places list ("Includes Tam Valley, … and Muir Beach";
--    Change town menu). Public, read-only.
grant select on public.places to anon, authenticated;
drop policy if exists places_read on public.places;
create policy places_read on public.places for select using (true);

-- 3. Sources that list other organizations' events. New events from them are credited
--    to the real host. (Admin → Tools → "Clean up venues and hosts" fixes older ones.)
update public.sources
   set is_aggregator = true
 where organization ilike '%chamber of commerce%'
    or organization ilike '%patch%'
    or organization = 'City of San Rafael';
-- AI-read pages take the flag from the organization.
update public.organizations o
   set is_aggregator = true
 where exists (select 1 from public.sources s where s.is_aggregator and lower(s.organization) = lower(o.name));

commit;

-- Check (run after): which sources are marked as listing other organizations' events.
--   select id, town, organization, method from sources where is_aggregator order by town, organization;
-- To mark another one: update sources set is_aggregator = true where id = <id>;
