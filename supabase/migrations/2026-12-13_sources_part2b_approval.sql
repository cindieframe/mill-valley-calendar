-- Sources part 2b + approval rules (Dec 13, 2026). Run BEFORE deploying the code.
-- Safe to re-run.
begin;

-- Trusted sources: their new events go straight onto the calendar unless a check
-- holds them (meeting-like title, address in another town, possible duplicate,
-- no time). Cindie, Dec 13: start with every calendar feed + Sweetwater's email
-- trusted; AI-read pages and aggregators (Patch) wait for review.
alter table public.sources add column if not exists trusted boolean not null default false;
update public.sources set trusted = true
where method in ('ical', 'squarespace', 'email') and not is_aggregator;

-- Why an imported event is waiting in the Moderation Queue (shown on its card).
alter table public.events add column if not exists review_reason text;

-- Zip codes per town, to spot events whose address is in another town.
-- Marin values filled in below; add them for each new town/county.
alter table public.towns add column if not exists zip_codes text[] not null default '{}';
update public.towns set zip_codes = '{94941,94942}'             where name = 'Mill Valley';
update public.towns set zip_codes = '{94939,94977}'             where name = 'Larkspur';
update public.towns set zip_codes = '{94925,94976}'             where name = 'Corte Madera';
update public.towns set zip_codes = '{94965,94966}'             where name = 'Sausalito';
update public.towns set zip_codes = '{94920}'                   where name = 'Tiburon';
update public.towns set zip_codes = '{94901,94903,94912,94913,94915}' where name = 'San Rafael';
update public.towns set zip_codes = '{94960,94979}'             where name = 'San Anselmo';
update public.towns set zip_codes = '{94930,94978}'             where name = 'Fairfax';
update public.towns set zip_codes = '{94957}'                   where name = 'Ross';
update public.towns set zip_codes = '{94945,94947,94949,94998}' where name = 'Novato';

commit;
