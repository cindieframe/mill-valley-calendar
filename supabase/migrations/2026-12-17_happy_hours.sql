-- Happy hours (Dec 17, 2026), part 1: collecting the data. Places (bars, restaurants,
-- breweries, wineries) and their standing specials ("Mon–Fri 3–6 PM, $2 off drafts").
-- Filled from Admin → Happy hours: find places with Google, read each place's own
-- website for its happy hour (preview first, saved only when you click Save), or add
-- by hand. Nothing is public yet — the public page comes once there's enough data.
-- Run in Supabase → SQL Editor as is. Safe to re-run.
create table if not exists public.hh_places (
  id              bigserial primary key,
  name            text not null,
  town            text not null,
  address         text,
  website         text,
  google_place_id text unique,
  read_url        text,                    -- the page the happy hour was read from
  last_checked_at timestamptz,
  note            text,                    -- what the last read found ("No happy hour on the website")
  created_at      timestamptz not null default now()
);
create unique index if not exists hh_places_name_town on public.hh_places (lower(name), town);

create table if not exists public.happy_hours (
  id         bigserial primary key,
  place_id   bigint not null references public.hh_places(id) on delete cascade,
  days       text[] not null,              -- {'Mon','Tue',…}
  start_time text not null,                -- "3:00 PM"
  end_time   text,                         -- "6:00 PM", or "Close"
  deal       text not null,                -- "$2 off drafts, half-price oysters"
  tags       text[] not null default '{}', -- beer, wine, cocktails, food
  status     text not null default 'approved' check (status in ('approved', 'hidden')),
  updated_at timestamptz not null default now()
);
create index if not exists happy_hours_place on public.happy_hours (place_id);

-- Server only for now (admin routes use the service key).
alter table public.hh_places enable row level security;
alter table public.happy_hours enable row level security;
