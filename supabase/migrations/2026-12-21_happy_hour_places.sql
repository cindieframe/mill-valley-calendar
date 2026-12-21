-- Happy hours: one permanent list of places per town (Dec 21, 2026).
-- Every place "Find new places" turns up is kept, marked "to check"; after a read
-- it is "checked" (with or without a happy hour); cafés and the like are "not a bar".
-- Run in Supabase → SQL Editor as is. Safe to re-run.
alter table public.hh_places add column if not exists state text not null default 'to_check';
alter table public.hh_places add column if not exists kinds text[] not null default '{}';  -- Google's types: bar, restaurant…

do $$ begin
  alter table public.hh_places add constraint hh_places_state check (state in ('to_check', 'checked', 'not_bar'));
exception when duplicate_object then null; end $$;

-- Places saved before today were all read already.
update public.hh_places set state = 'checked' where state = 'to_check' and last_checked_at is not null;
