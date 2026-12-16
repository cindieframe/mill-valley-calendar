-- Holidays and closures listed as events (Dec 16, 2026): "Martin Luther King Day",
-- "Legal Holiday – City Offices Closed", "Library Closed". New imports reject these
-- automatically (app/lib/moderation.ts); this rejects the upcoming ones already stored.
-- Events a person submitted are left alone. Rejected events stay under Admin → Rejected.
-- Run in Supabase → SQL Editor as is — no changes needed. Safe to re-run.
begin;

update public.events e
   set status = 'rejected',
       rejected_note = 'Auto-rejected: administrative event not suitable for public calendar.'
 where e.status in ('approved', 'pending')
   and e.date >= (now() at time zone 'America/Los_Angeles')::date
   and not exists (select 1 from public.event_contacts c where c.event_id = e.id)
   and (
        e.title ~* 'legal holiday'
     or e.title ~* '\m(offices?|library|libraries|city hall|facilities|branches)\s+(is\s+|are\s+|will be\s+)?closed\M'
     or e.title ~* '^\s*closed\M'
     or e.title ~* '\mclosed\s+(for|in observance|today|on)\M'
     or e.title ~* '^\s*(new year[''’]?s( day| eve)?|martin luther king( jr\.?)?([''’]s birthday| day)?|mlk( jr\.?)? day|presidents[''’]? day|washington[''’]?s birthday|lincoln[''’]?s birthday|cesar ch[aá]vez day|memorial day|juneteenth|independence day|fourth of july|4th of july|labor day|indigenous peoples[''’]? day|columbus day|veterans[''’]? day|thanksgiving( day| holiday)?|day after thanksgiving|christmas( day| eve)?|holiday)(\s*(holiday|\(observed\)|observed))?\s*[.!]?\s*$'
   );

commit;
