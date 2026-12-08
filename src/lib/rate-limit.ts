import { NextRequest, NextResponse } from "next/server";
import { db as server, query, transaction } from "@/server/db";

// Real rate limiting for the unauthenticated OpenAI routes, on top of the
// same-origin guard. Two ceilings:
//   - per-IP sliding window: discourages a single client hammering the key.
//     Best-effort only — the IP comes from request headers, so treat it as a
//     speed-bump, not a hard control.
//   - global daily cap: the money backstop — once the whole app has made N
//     OpenAI calls in 24h, further calls are refused regardless of IP.
// Backed by Siege's own database, which only the server can reach (since 16 Nov 2026,
// when the data moved from Supabase to Neon), so nobody outside can wipe the log to reset
// the cap. The limiter fails OPEN on any DB error so a glitch never
// bricks the owner's own use; the guaranteed financial stop is the hard monthly
// cap set on the OpenAI account dashboard, which no client can touch.

const PER_IP_LIMIT = 20;
const PER_IP_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const GLOBAL_DAILY_LIMIT = 200; // total AI calls / 24h across all IPs (money cap)

// The usage log lives in Siege's own database, reached only from the server.
const db = process.env.DATABASE_URL ? server : null;

function clientIp(request: NextRequest): string {
  // Prefer x-real-ip (set by Vercel's edge to the true client IP) over the
  // client-controllable x-forwarded-for. Per-IP is best-effort; the global
  // daily cap is the real backstop and does not depend on the IP being honest.
  const real = request.headers.get("x-real-ip");
  if (real) return real.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function tooMany(message: string, retryAfterSec: number): NextResponse {
  return NextResponse.json(
    { success: false, error: message },
    { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
  );
}

/**
 * Enforce the per-IP + global-daily limits for an AI route. Returns a 429 to short-circuit, or null to
 * proceed. Counting and recording happen in one transaction under Siege's writer lock, so calls arriving
 * together are counted in turn and none slips under the cap. Since 16 Nov 2026 it fails CLOSED: if the
 * allowance cannot be checked, the paid call is refused (only signed-in devices reach these routes now).
 */
export async function enforceRateLimit(request: NextRequest, route: string): Promise<NextResponse | null> {
  if (!db) return NextResponse.json({ success: false, error: "AI is not available right now." }, { status: 503 });
  const ledger = db;
  try {
    return await transaction(async () => {
      const ip = clientIp(request);
      const now = Date.now();
      const windowStart = new Date(now - PER_IP_WINDOW_MS).toISOString();
      const dayStart = new Date(now - 24 * 60 * 60 * 1000).toISOString();

      // The voice coach's speech has an allowance of its own (enforceSpeechLimit), so it is left out here:
      // a long workout must never use up the food photos' day, nor they its.
      const counts = await query<{ ip_n: number; day_n: number }>(
        "select count(*) filter (where ip = $1 and created_at >= $2)::int as ip_n, count(*) filter (where created_at >= $3)::int as day_n from ai_usage where route <> 'speech'",
        [ip, windowStart, dayStart],
      );
      if (counts.rows[0].day_n >= GLOBAL_DAILY_LIMIT) {
        return tooMany("Daily AI limit reached. Try again tomorrow.", 3600);
      }
      if (counts.rows[0].ip_n >= PER_IP_LIMIT) {
        return tooMany("Too many requests. Slow down.", 600);
      }

      // Record the allowed call, in the same transaction as the count.
      const recorded = await ledger.from("ai_usage").insert({ id: crypto.randomUUID(), ip, route });
      if (recorded.error) throw recorded.error;
      return null;
    });
  } catch {
    return NextResponse.json({ success: false, error: "AI is not available right now. Try again in a minute." }, { status: 503 });
  }
}

// The voice coach speaks a few dozen short lines a workout, each its own call. Its allowance: 300 lines an
// hour from one address and 1,200 a day in all (about fifteen workouts; a line costs a fraction of a cent).
const SPEECH_PER_IP_HOUR = 300;
const SPEECH_PER_DAY = 1_200;

/**
 * The voice coach's allowance, counted apart from the food routes'. It takes a lock of its own (not the
 * writers' lock), so a session fetching lines ahead never queues behind, or holds up, his set saves. Returns
 * a 429 or 503 to short-circuit, or null to proceed. Fails closed.
 */
export async function enforceSpeechLimit(request: NextRequest): Promise<NextResponse | null> {
  if (!db) return NextResponse.json({ error: "The voice is not available right now." }, { status: 503 });
  try {
    return await transaction(async () => {
      const ip = clientIp(request);
      const counts = await query<{ ip_n: number; day_n: number }>(
        "select count(*) filter (where ip = $1 and created_at > now() - interval '1 hour')::int as ip_n, count(*)::int as day_n from ai_usage where route = 'speech' and created_at > now() - interval '1 day'",
        [ip],
      );
      if (counts.rows[0].day_n >= SPEECH_PER_DAY) return tooMany("The voice has spoken its fill for today. The iPhone's own voice takes over.", 3600);
      if (counts.rows[0].ip_n >= SPEECH_PER_IP_HOUR) return tooMany("Too many lines this hour. The iPhone's own voice takes over.", 600);
      await query("insert into ai_usage (id, ip, route) values ($1, $2, 'speech')", [crypto.randomUUID(), ip]);
      // Speech rows older than two days count for nothing; they go.
      await query("delete from ai_usage where route = 'speech' and created_at < now() - interval '2 days'");
      return null;
    }, "limit:speech");
  } catch {
    return NextResponse.json({ error: "The voice is not available right now." }, { status: 503 });
  }
}
