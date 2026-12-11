-- Missing descriptions (Dec 11, 2026)
-- importFeed reads an event's own page once when the feed sent no description
-- (e.g. CivicPlus city calendars send only a link). This records that the page
-- was checked, so it isn't re-read on every daily sync.
alter table events add column if not exists details_checked_at timestamptz;
