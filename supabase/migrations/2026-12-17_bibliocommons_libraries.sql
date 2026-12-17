-- Library calendars on BiblioCommons (Dec 17, 2026): a free reader, and every
-- library source that was read by AI from a BiblioCommons events page switched to it
-- (Marin County Free Library branches: Corte Madera, Novato, South Novato, Fairfax,
-- Civic Center). See readBiblioCommons in app/lib/structuredEvents.ts.
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
begin;

-- 1. New way of reading a source: BiblioCommons library event data.
alter table public.sources drop constraint if exists sources_method_check;
alter table public.sources add constraint sources_method_check
  check (method in ('ical','tribe','squarespace','jsonld','revize','bibliocommons','ai_page','email','manual_annual'));

-- 2. Automatic checks read them daily, like feeds (free).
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
      and (s.method in ('ical', 'squarespace', 'tribe', 'jsonld', 'revize', 'bibliocommons')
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
revoke all on function public.claim_due_sources(int, text) from public, anon, authenticated;
grant execute on function public.claim_due_sources(int, text) to service_role;

-- 3. AI-read library sources whose address is a BiblioCommons events page → free reader.
--    Same source, same events: the reader matches the events the AI already saved.
create temporary table biblio_switch on commit drop as
  select id, organization from public.sources
   where method = 'ai_page'
     and urls[1] ~* '^https?://[a-z0-9-]+\.bibliocommons\.com/(v2/)?events';

update public.sources s
   set method = 'bibliocommons',
       last_error = null, last_checked_at = null,
       note = 'Library calendar (BiblioCommons) — read directly, free (Dec 17).'
  from biblio_switch b
 where s.id = b.id;

-- The AI reader no longer reads these pages.
update public.organizations o
   set website = coalesce(o.website, 'https://www.marinlibrary.org'), website_url = null, extra_urls = '{}'
  from biblio_switch b
 where lower(o.name) = lower(b.organization)
   and o.website_url ~* 'bibliocommons\.com';
delete from public.source_pages p using biblio_switch b where p.source_id = b.id;

commit;

-- Check (run after): the library sources and how they're read.
--   select id, town, organization, method, status, urls[1] from sources where urls[1] ilike '%bibliocommons%' order by town;
