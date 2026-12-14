import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin as supabase } from "../../lib/supabaseAdmin";
import { requireAdmin, canManageTown, forbiddenTown } from "../../lib/adminAuth";
import { parseSweetwater } from "@/lib/email-parsers/sweetwater";
import { ensureSource, createMatcher, markSourceChecked } from "../../lib/eventMatch";
import { decideNewEvent, isSourceTrusted, loadTownDirectory } from "../../lib/approval";
import { loadSweetwaterLinks, findSweetwaterLink, SWEETWATER_LIST_URL } from "../../lib/sweetwaterLinks";

const SWEETWATER_TOWN = "Mill Valley";

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  if (!(await canManageTown(auth.admin, SWEETWATER_TOWN))) return forbiddenTown(SWEETWATER_TOWN);

  const { text } = await req.json();

  if (!text) {
    return NextResponse.json({ error: "No text provided" }, { status: 400 });
  }

  const parsed = parseSweetwater(text);

  if (parsed.length === 0) {
    return NextResponse.json({ inserted: 0, events: [] });
  }

  // Each show's own page from the venue's list view; the events list if a show isn't found.
  const links = await loadSweetwaterLinks();

  const events = parsed.map((e) => ({

    title: e.title,
    date: parseDate(e.date),
    time: e.time,
    location: "Sweetwater Music Hall",
    address: "19 Corte Madera Avenue, Mill Valley, CA 94941",
    organization: "Sweetwater Music Hall",
    category: 'arts',
    status: "pending",
    source: "sweetwater-email",
    town: SWEETWATER_TOWN,
   cost: e.ticketStatus === "No Cover" ? "Free" : e.ticketStatus === "Sold Out" ? "Sold Out" : "",
    tags: e.ticketStatus === "No Cover" ? "free,music" : "music",
    website: findSweetwaterLink(links, { title: e.title, date: parseDate(e.date), soldOut: e.ticketStatus === "Sold Out" }) || SWEETWATER_LIST_URL,
  }));
  // Links that only go to the venue's homepage or list (older imports) get the show's page.
  const GENERIC = ["", "https://sweetwatermusichall.org", "https://sweetwatermusichall.org/", SWEETWATER_LIST_URL];
  let linksFixed = 0;

  // Same matching as the other importers: this email source's earlier copy (even
  // if the title changed slightly) or another source's identical listing, in Mill Valley.
  const sourceId = await ensureSource({ town: SWEETWATER_TOWN, organization: "Sweetwater Music Hall", method: "email" });
  let inserted = 0;
  let skipped = 0;
  const matcher = await createMatcher({ sourceId, town: SWEETWATER_TOWN, dates: events.map(e => e.date), uids: [] });
  const [trusted, directory] = await Promise.all([isSourceTrusted(sourceId), loadTownDirectory()]);

  for (const event of events) {
    const snapshot = { title: event.title, date: event.date, time: event.time || null, end_time: null, description: null };
    const existing = matcher.match({ title: event.title, date: event.date, time: event.time });
    if (existing) {
      if (event.website !== SWEETWATER_LIST_URL) {
        const { data: fixed } = await supabase.from("events").update({ website: event.website })
          .eq("id", existing.id).or(`website.is.null,website.in.(${GENERIC.map(g => `"${g}"`).join(",")})`).select("id");
        if (fixed?.length) linksFixed++;
      }
      const { snapshot: _prev, matchedBy: _by, ...row } = existing;
      matcher.record(row, null, snapshot);
      skipped++;
      continue;
    }
    const decision = decideNewEvent({
      trusted, title: event.title, time: event.time, address: event.address, town: SWEETWATER_TOWN, directory,
      possibleDuplicateOf: matcher.likelyDuplicate({ title: event.title, date: event.date, time: event.time }),
    });
    const { data: created, error } = await supabase.from("events")
      .insert([{ ...event, status: decision.status, review_reason: decision.review_reason, town: decision.town }])
      .select("id").single();
    if (!error && created) {
      inserted++;
      matcher.record({ id: created.id, title: event.title, date: event.date, time: event.time || null, end_time: null, description: null,
        status: decision.status, cancelled_at: null, ical_uid: null, feed_id: null, status_before_removal: null }, null, snapshot);
    } else skipped++;
  }
  await matcher.flush();
  await markSourceChecked(sourceId, { newEvents: inserted });

  const linked = events.filter(e => e.website !== SWEETWATER_LIST_URL).length;
  return NextResponse.json({ inserted, skipped, linksFixed, linked, total: events.length, siteReached: links.length > 0 });
}

// Converts "Tuesday, April 28" → "2026-04-28"
function parseDate(dateStr: string): string {
  const current = new Date();
  const year = current.getFullYear();
  const parsed = new Date(`${dateStr}, ${year}`);
  // If the date is in the past, it's probably next year
  if (parsed < current) {
    parsed.setFullYear(year + 1);
  }
  return parsed.toISOString().split("T")[0];
}