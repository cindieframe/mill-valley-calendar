-- Sources, part 3 (Dec 14, 2026): automatic daily checks.
-- See project doc "Plan — one Sources page" and app/lib/autoChecks.ts.
--
-- BEFORE RUNNING: replace PASTE_CRON_SECRET_HERE (step 5) with the value of
-- CRON_SECRET from Vercel → Settings → Environment Variables.
-- Run in Supabase → SQL Editor. Safe to re-run.
begin;

-- 1. Change detection: the section fingerprints seen at the last successful read.
alter table public.source_pages add column if not exists section_hashes text[];
alter table public.source_pages add column if not exists last_changed_at timestamptz;

-- 2. A run "claims" the sources it is checking so two runs never check the same one.
alter table public.sources add column if not exists check_claimed_at timestamptz;

-- 3. AI requests sent through the Batch API (half price), saved by a later run.
create table if not exists public.ai_batches (
  id            bigserial primary key,
  anthropic_id  text unique,
  status        text not null default 'sending' check (status in ('sending','submitted','ended','done')),
  request_count int not null default 0,
  created_at    timestamptz not null default now(),
  ended_at      timestamptz
);
alter table public.ai_batches enable row level security;

create table if not exists public.ai_batch_items (
  id            bigserial primary key,
  batch_id      bigint not null references public.ai_batches(id) on delete cascade,
  custom_id     text not null,
  source_id     bigint not null references public.sources(id) on delete cascade,
  url           text not null,
  commit_hashes text[] not null default '{}',   -- saved to source_pages once the result is saved
  fetched_via   text,
  partial       boolean not null default false, -- only changed sections were sent
  est_cost_usd  numeric(10,5) not null default 0,
  status        text not null default 'waiting' check (status in ('waiting','saving','saved','failed')),
  claimed_at    timestamptz,
  result        jsonb,
  created_at    timestamptz not null default now(),
  unique (batch_id, custom_id)
);
create index if not exists ai_batch_items_waiting_idx on public.ai_batch_items (source_id) where status in ('waiting','saving');
alter table public.ai_batch_items enable row level security;

-- 4. Functions used by /api/check-sources (server only).

-- How often a source is checked: check_every_days (daily; Patch weekly), except
-- quiet AI pages — no event-like change for 14 days — every 3 days. A page goes back
-- to daily as soon as it changes. Feeds are free, so they stay daily.
create or replace function public.source_check_days(source_id bigint, method text, check_every_days int)
returns int
language sql stable
set search_path = public
as $$
  select case
    when method = 'ai_page'
     and (select max(p.last_changed_at) from public.source_pages p where p.source_id = source_check_days.source_id)
         < now() - interval '14 days'
    then greatest(check_every_days, 3)
    else check_every_days
  end;
$$;

-- Claims up to max_count sources that are due: active or seasonal, in an active
-- town, not checked within check_every_days (daily; Patch weekly). ai_mode:
-- 'all' | 'no_aggregators' (80% of the AI cap used) | 'none' (cap reached: feeds only).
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
      and (s.method in ('ical', 'squarespace')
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

-- This month's AI spending (Pacific time) against the cap, plus batch requests
-- still waiting for results (estimated).
create or replace function public.ai_budget()
returns jsonb
language sql stable
set search_path = public
as $$
  select jsonb_build_object(
    'cap', coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'ai_monthly_cap_usd'), 10),
    'spent', coalesce((select sum(cost_usd) from public.ai_usage
                       where at >= (date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')), 0),
    'in_flight', coalesce((select sum(est_cost_usd) from public.ai_batch_items where status in ('waiting', 'saving')), 0)
  );
$$;

-- Server only: the public (anon) and signed-in roles can't call these.
revoke all on function public.claim_due_sources(int, text) from public, anon, authenticated;
revoke all on function public.ai_budget() from public, anon, authenticated;
revoke all on function public.source_check_days(bigint, text, int) from public, anon, authenticated;
grant execute on function public.source_check_days(bigint, text, int) to service_role;
grant execute on function public.claim_due_sources(int, text) to service_role;
grant execute on function public.ai_budget() to service_role;

-- 5. The scheduler. The secret is kept in Supabase Vault, not in the job text.
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
declare
  secret_value text := 'PASTE_CRON_SECRET_HERE';
  existing uuid;
begin
  if secret_value = 'PASTE_CRON_SECRET_HERE' or length(secret_value) < 16 then
    raise exception 'Paste the CRON_SECRET value from Vercel into step 5 before running.';
  end if;
  select id into existing from vault.secrets where name = 'townstir_cron_secret';
  if existing is null then
    perform vault.create_secret(secret_value, 'townstir_cron_secret', 'Bearer token for /api/check-sources');
  else
    perform vault.update_secret(existing, secret_value);
  end if;
end $$;

-- Every 15 minutes. Re-running this replaces the job (same name).
select cron.schedule(
  'townstir-check-sources',
  '*/15 * * * *',
  $job$
  select net.http_post(
    url := 'https://www.townstir.com/api/check-sources',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'townstir_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
  $job$
);

commit;

-- Checks (run after; give it 15 minutes):
--   select jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
--   select status_code, left(content, 300), created from net._http_response order by created desc limit 5;
--     (200 = worked; 401 = the secret doesn't match Vercel's CRON_SECRET)
-- To stop the automatic checks: select cron.unschedule('townstir-check-sources');
