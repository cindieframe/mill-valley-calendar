-- Dec 13, 2026 (run by Cindie): Connected feeds counts, syncs, feed removal and
-- "removed by source" all filter events by feed_id; without an index each one
-- scanned the whole events table (60k+ rows).
create index if not exists events_feed_id_idx on public.events (feed_id);
create index if not exists events_status_date_idx on public.events (status, date);
