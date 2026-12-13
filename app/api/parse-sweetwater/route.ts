import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin as supabase } from "../../lib/supabaseAdmin";
import { requireAdmin, canManageTown, forbiddenTown } from "../../lib/adminAuth";
import { parseSweetwater } from "@/lib/email-parsers/sweetwater";
import { ensureSource, findExistingEvent, linkEventSource, markSourceChecked } from "../../lib/eventMatch";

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
    website: "https://sweetwatermusichall.org",
  }));

  // Same matching as the other importers: this email source's earlier copy (even
  // if the title changed slightly) or another source's identical listing, in Mill Valley.
  const sourceId = await ensureSource({ town: SWEETWATER_TOWN, organization: "Sweetwater Music Hall", method: "email" });
  let inserted = 0;
  let skipped = 0;

  for (const event of events) {
    const snapshot = { title: event.title, date: event.date, time: event.time || null, end_time: null, description: null };
    const existing = await findExistingEvent({ sourceId, title: event.title, date: event.date, time: event.time, town: SWEETWATER_TOWN });
    if (existing) {
      await linkEventSource(existing.id, sourceId, null, snapshot);
      skipped++;
      continue;
    }
    const { data: created, error } = await supabase.from("events").insert([event]).select("id").single();
    if (!error && created) {
      inserted++;
      await linkEventSource(created.id, sourceId, null, snapshot);
    } else skipped++;
  }
  await markSourceChecked(sourceId, { newEvents: inserted });

  return NextResponse.json({ inserted, skipped });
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