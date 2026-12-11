-- Sources, part 1 (Dec 11, 2026) — see project doc "Plan — one Sources page".
-- One list of event sources per town, replacing (later) ical_feeds and the
-- Saved Sources kept in organizations.website_url. Run in Supabase → SQL Editor.
-- Safe to re-run: tables use IF NOT EXISTS and the copies skip rows already copied.
--
-- Part 1 only CREATES and COPIES. Nothing that runs today reads these tables
-- yet, so the site and the existing import screens work exactly as before.
-- All tables are server-only (row level security on, no policies).
begin;

-- 1. Sources ----------------------------------------------------------------
create table if not exists public.sources (
  id               bigserial primary key,
  town             text not null,
  organization     text not null,
  -- how Townstir reads it
  method           text not null check (method in ('ical','tribe','squarespace','ai_page','email','manual_annual')),
  urls             text[] not null default '{}',
  status           text not null default 'active' check (status in ('active','paused','seasonal')),
  is_aggregator    boolean not null default false,
  check_every_days int not null default 1,          -- 1 = daily; Patch = 7
  last_checked_at  timestamptz,
  last_new_event_at timestamptz,
  last_error       text,
  error_count      int not null default 0,
  legacy_feed_id   bigint unique,                   -- ical_feeds.id it was copied from
  created_at       timestamptz not null default now()
);
create unique index if not exists sources_town_org_method
  on public.sources (town, lower(organization), method);
alter table public.sources enable row level security;

-- 2. Pages of an AI source, for change detection (filled in part 3) ---------
create table if not exists public.source_pages (
  source_id       bigint not null references public.sources(id) on delete cascade,
  url             text not null,
  content_hash    text,
  last_fetched_at timestamptz,
  fetched_via     text check (fetched_via in ('direct','browserless')),
  primary key (source_id, url)
);
alter table public.source_pages enable row level security;

-- 3. Every source that lists an event (not just the first) ------------------
-- Removing a source will delete only events no other source still lists.
create table if not exists public.event_sources (
  event_id     bigint not null references public.events(id) on delete cascade,
  source_id    bigint not null references public.sources(id) on delete cascade,
  external_uid text,                                -- the source's own id for the event
  last_seen_at timestamptz not null default now(),
  primary key (event_id, source_id)
);
create index if not exists event_sources_source_idx on public.event_sources (source_id);
create unique index if not exists event_sources_uid_idx
  on public.event_sources (source_id, external_uid) where external_uid is not null;
alter table public.event_sources enable row level security;

-- 4. AI spending log + monthly cap ------------------------------------------
create table if not exists public.ai_usage (
  id            bigserial primary key,
  at            timestamptz not null default now(),
  source_id     bigint references public.sources(id) on delete set null,
  purpose       text not null,                      -- extract | describe | categorize
  model         text not null,
  batch         boolean not null default false,
  input_tokens  int not null default 0,
  output_tokens int not null default 0,
  cost_usd      numeric(10,5) not null default 0
);
create index if not exists ai_usage_at_idx on public.ai_usage (at);
alter table public.ai_usage enable row level security;

create table if not exists public.app_settings (
  key   text primary key,
  value jsonb not null
);
alter table public.app_settings enable row level security;
-- Cindie, Dec 11: $10/month total for all towns.
insert into public.app_settings (key, value) values ('ai_monthly_cap_usd', '10')
on conflict (key) do nothing;

-- 5. Copy today's sources ----------------------------------------------------
-- Canonical town name ("mill-valley" → "Mill Valley") via the towns table.
create or replace function pg_temp.canon_town(t text) returns text language sql as $$
  select coalesce((select name from public.towns where name ilike t or slug ilike t limit 1), t)
$$;

-- 5a. Connected feeds (iCal + Squarespace pages)
insert into public.sources (town, organization, method, urls, status, legacy_feed_id, last_checked_at)
select pg_temp.canon_town(f.town), f.organization,
       case when f.url ~* '(\?ical=1|\.ics|ical|calendarfeed)' then 'ical' else 'squarespace' end,
       array[f.url],
       case when f.active then 'active' else 'paused' end,
       f.id, f.last_synced
from public.ical_feeds f
where f.town is not null and f.url is not null
on conflict do nothing;

-- 5b. Saved Sources (AI page reading). Patch is an aggregator that changes daily → weekly.
insert into public.sources (town, organization, method, urls, is_aggregator, check_every_days, last_checked_at)
select pg_temp.canon_town(o.town), o.name, 'ai_page',
       array[o.website_url] || coalesce(o.extra_urls, '{}'),
       coalesce(o.is_aggregator, false),
       case when o.name ilike 'patch%' then 7 else 1 end,
       o.last_extracted_at
from public.organizations o
where o.website_url is not null and o.town is not null
on conflict do nothing;

-- 5c. Sweetwater email import
insert into public.sources (town, organization, method, urls)
select coalesce((select town from public.events where organization = 'Sweetwater Music Hall' and town is not null limit 1), 'Mill Valley'),
       'Sweetwater Music Hall', 'email', '{}'
on conflict do nothing;

-- 6. Link existing events to their source ------------------------------------
-- Feed events: by the feed they came from.
insert into public.event_sources (event_id, source_id, external_uid)
select e.id, s.id, e.ical_uid
from public.events e
join public.sources s on s.legacy_feed_id = e.feed_id
on conflict do nothing;

-- AI and email events (no feed): by organization name within the town.
insert into public.event_sources (event_id, source_id)
select e.id, s.id
from public.events e
join public.sources s
  on s.method in ('ai_page','email')
 and lower(s.organization) = lower(e.organization)
 and s.town = e.town
where e.feed_id is null
on conflict do nothing;

commit;

-- Check (run after): one row per method with counts.
-- select method, count(*) as sources,
--        (select count(*) from event_sources es join sources s2 on s2.id = es.source_id where s2.method = s.method) as linked_events
-- from sources s group by method order by method;
