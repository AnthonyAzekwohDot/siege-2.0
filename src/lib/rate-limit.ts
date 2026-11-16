import { NextRequest, NextResponse } from "next/server";
import { db as server, transaction } from "@/server/db";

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

      const [perIp, globalDay] = await Promise.all([
        ledger.from("ai_usage").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", windowStart),
        ledger.from("ai_usage").select("id", { count: "exact", head: true }).gte("created_at", dayStart),
      ]);
      if (perIp.error || globalDay.error) throw perIp.error ?? globalDay.error;

      if ((globalDay.count ?? 0) >= GLOBAL_DAILY_LIMIT) {
        return tooMany("Daily AI limit reached. Try again tomorrow.", 3600);
      }
      if ((perIp.count ?? 0) >= PER_IP_LIMIT) {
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
