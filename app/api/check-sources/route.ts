import { NextRequest, NextResponse } from 'next/server'
import { isCronRequest } from '../../lib/adminAuth'
import { runChecks } from '../../lib/autoChecks'

// Automatic source checks. Called every 15 minutes by Supabase's scheduler
// (pg_cron + pg_net, migration 2026-12-14_sources_part3_auto_checks.sql) with
// Authorization: Bearer CRON_SECRET. Each run does what fits in its time limit;
// the rest is picked up by the next run. See app/lib/autoChecks.ts.
export const maxDuration = 300
export const dynamic = 'force-dynamic'

async function handle(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const started = Date.now()
  // Stop well before Vercel's 300-second limit.
  const summary = await runChecks(started + 270_000)
  return NextResponse.json({ ok: true, seconds: Math.round((Date.now() - started) / 1000), ...summary })
}

export const GET = handle
export const POST = handle
