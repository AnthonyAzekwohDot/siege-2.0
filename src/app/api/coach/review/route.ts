import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOriginGuard } from "@/lib/api-guard";
import { requireSession } from "@/server/auth";
import { localDay } from "@/server/coach/record";
import { readReview, REVIEW_DAYS, writeReview } from "@/server/coach/review";
import { addDays, withZone, zoneFrom } from "@/server/zone";

// The coach's review of one training day. GET reads the stored review (and whether the sets have changed
// since); POST writes one, or returns the one already written for the same sets, unpaid. The server reads
// the sets from the database itself: the phone only says which day.

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** A real calendar day, not after today and not older than the review window. */
function dayFrom(raw: unknown, tz: string): string | null {
  const d = Day.safeParse(raw);
  if (!d.success) return null;
  const t = Date.parse(`${d.data}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d.data) return null;
  const today = localDay(tz);
  return d.data > today || d.data < addDays(today, -REVIEW_DAYS) ? null : d.data;
}

const noStore = { headers: { "cache-control": "no-store" } };

export async function GET(request: NextRequest) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const tz = zoneFrom(request.headers.get("x-tz"));
  const date = dayFrom(request.nextUrl.searchParams.get("date"), tz);
  if (!date) return NextResponse.json({ error: "Which day? A date, not in the future." }, { status: 400 });
  try {
    return NextResponse.json(await withZone(tz, () => readReview(date)), noStore);
  } catch (e) {
    console.error("[siege] review read:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The review could not be read." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const tz = zoneFrom(request.headers.get("x-tz"));
  const body = (await request.json().catch(() => null)) as { date?: unknown } | null;
  const date = dayFrom(body?.date, tz);
  if (!date) return NextResponse.json({ error: "Which day? A date, not in the future." }, { status: 400 });
  try {
    return NextResponse.json(await withZone(tz, () => writeReview(tz, date)), noStore);
  } catch (e) {
    console.error("[siege] review:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The coach could not review the session. Try again in a minute." }, { status: 500 });
  }
}
