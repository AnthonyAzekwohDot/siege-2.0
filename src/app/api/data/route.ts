import { NextRequest, NextResponse } from "next/server";
import * as Q from "@/server/queries";
import { sameOriginGuard } from "@/lib/api-guard";

// Every read and write of Siege's data comes through here: { fn, args } names one of the data
// functions in src/server/queries.ts, and only those can be called. The browser holds no database
// credential at all.

export const dynamic = "force-dynamic";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const FUNCTIONS = new Map<string, (...args: any[]) => Promise<unknown>>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Object.entries(Q).filter(([, v]) => typeof v === "function") as [string, (...args: any[]) => Promise<unknown>][],
);

const DEFAULT_TZ = "Africa/Lagos";
function zone(raw: string | null): string {
  if (!raw || raw.length > 64) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: raw });
    return raw;
  } catch {
    return DEFAULT_TZ;
  }
}

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const body = (await request.json().catch(() => null)) as { fn?: unknown; args?: unknown } | null;
  const fn = typeof body?.fn === "string" ? FUNCTIONS.get(body.fn) : undefined;
  if (!fn || !Array.isArray(body?.args) || body.args.length > 8) {
    return NextResponse.json({ error: "Unknown request." }, { status: 400 });
  }
  // The data functions work out "today" and meal times in local time, as they did in the browser.
  // Siege has one user, so every request carries the same zone.
  process.env.TZ = zone(request.headers.get("x-tz"));
  try {
    const data = await fn(...body.args);
    return NextResponse.json({ data: data ?? null }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const err = e as { message?: string; code?: string };
    console.error("[siege] data:", body.fn, err.code ?? "", (err.message ?? String(e)).slice(0, 200));
    return NextResponse.json({ error: err.message ?? "Something went wrong.", code: err.code }, { status: 500 });
  }
}
