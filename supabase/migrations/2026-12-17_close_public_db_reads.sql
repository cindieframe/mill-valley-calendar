-- Close direct database reads (Dec 17, 2026). The site's public key is in every
-- visitor's browser (normal for Supabase), so anyone could download every approved
-- event straight from the database in one request. Public pages now read on the
-- server (app/lib/publicReader.ts), so browsers no longer need to read events or
-- places. Admins and signed-in organizations keep reading what they could before.
-- Run AFTER deploying the code. Run in Supabase → SQL Editor as is. Safe to re-run.
begin;

-- Events: no reads for anonymous visitors; admins see everything, organizations their own.
drop policy if exists "Read approved events, or own / admin" on public.events;
drop policy if exists "Read own or admin events" on public.events;
create policy "Read own or admin events" on public.events
  for select to authenticated
  using ((select is_admin()) or owns_org_named(organization));

-- Nearby places: read only on the server.
drop policy if exists places_read on public.places;
revoke select on public.places from anon, authenticated;

commit;

-- Check (run after): should list only "Read own or admin events" for select.
--   select policyname, roles, cmd from pg_policies where tablename = 'events' order by cmd;
