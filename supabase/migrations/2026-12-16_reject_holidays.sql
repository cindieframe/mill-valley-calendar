-- Closures and legal holidays listed as events (Dec 16, 2026): "Library Closed for
-- Martin Luther King, Jr. Day", "Christmas Day - Legal Holiday", "CLOSED — MLK Day".
-- New imports reject these automatically (app/lib/moderation.ts); this rejects the
-- upcoming ones already stored. Titles that are only a holiday's name ("New Years")
-- are NOT rejected — they can be a business's real event; new ones are held for review.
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
   );

commit;
