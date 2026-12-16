-- Nearby places (Dec 15, 2026): named communities that aren't Townstir towns.
-- An address that names one is filed under its town; a place with no town is held
-- as "Venue is in <place>". Zip codes are used only when no place is named, and only
-- when the zip belongs to one town (94965 = Sausalito, Marin City and Muir Beach).
-- See locateAddress in app/lib/approval.ts.
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
-- To change a place later: update places set town = 'Mill Valley' where name = 'Stinson Beach';
--   (town = null → held for review; or add it as a town of its own)
begin;

create table if not exists public.places (
  name   text primary key,             -- as written in addresses: "Muir Beach"
  town   text,                         -- the town it's shown with; null = its own place (held)
  county text not null default 'Marin',
  note   text
);
alter table public.places enable row level security;   -- server only

insert into public.places (name, town, note) values
  -- Mill Valley
  ('Tam Valley',          'Mill Valley', null),
  ('Tamalpais Valley',    'Mill Valley', null),
  ('Homestead Valley',    'Mill Valley', null),
  ('Strawberry',          'Mill Valley', null),
  ('Almonte',             'Mill Valley', null),
  ('Muir Beach',          'Mill Valley', 'Its own community; shown on Mill Valley''s calendar (Cindie, Dec 15).'),
  -- Sausalito
  ('Marin City',          'Sausalito',   'Its own community; shown on Sausalito''s calendar. Could become its own town (Cindie, Dec 15).'),
  -- Larkspur
  ('Greenbrae',           'Larkspur',    null),
  ('Kentfield',           'Larkspur',    null),
  -- San Anselmo
  ('Sleepy Hollow',       'San Anselmo', null),
  -- San Rafael
  ('Terra Linda',         'San Rafael',  null),
  ('Lucas Valley',        'San Rafael',  null),
  ('Marinwood',           'San Rafael',  null),
  ('Santa Venetia',       'San Rafael',  null),
  -- Fairfax
  ('Woodacre',            'Fairfax',     null),
  ('Forest Knolls',       'Fairfax',     null),
  ('Lagunitas',           'Fairfax',     null),
  ('San Geronimo',        'Fairfax',     null),
  -- Tiburon
  ('Belvedere',           'Tiburon',     null),
  -- Novato
  ('Bel Marin Keys',      'Novato',      null),
  ('Black Point',         'Novato',      null),
  -- West Marin: their own places, held for review (a "West Marin" area page later)
  ('Stinson Beach',       null,          'Held for now; West Marin (Cindie, Dec 15).'),
  ('Bolinas',             null,          'West Marin'),
  ('Point Reyes Station', null,          'West Marin'),
  ('Point Reyes',         null,          'West Marin'),
  ('Inverness',           null,          'West Marin'),
  ('Olema',               null,          'West Marin'),
  ('Nicasio',             null,          'West Marin'),
  ('Tomales',             null,          'West Marin'),
  ('Dillon Beach',        null,          'West Marin'),
  ('Marshall',            null,          'West Marin')
on conflict (name) do nothing;

-- Events already filed under Sausalito because of the shared 94965 zip, though their
-- address says Muir Beach → Mill Valley (and drop that "Moved" note).
update public.events
   set town = 'Mill Valley',
       review_reason = nullif(trim(both ' ·' from replace(coalesce(review_reason, ''), 'Moved from Mill Valley: address says Sausalito', '')), '')
 where town = 'Sausalito'
   and date >= (now() at time zone 'America/Los_Angeles')::date
   and (address ilike '%muir beach%' or location ilike '%muir beach%');

commit;

-- Check (run after):
--   select id, title, date, town, status, review_reason from events
--    where (address ilike '%muir beach%' or location ilike '%muir beach%') and date >= current_date;
