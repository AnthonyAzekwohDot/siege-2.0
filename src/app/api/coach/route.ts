import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOriginGuard } from "@/lib/api-guard";
import { requireSession } from "@/server/auth";
import { transaction } from "@/server/db";
import { CoachError, coachState, coachTurn, deleteThread, listThreads, threadView } from "@/server/coach/turn";

// An answer can take a while; it streams as it is written.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const zone = (raw: string | null) => {
  try {
    if (raw && raw.length <= 64) {
      new Intl.DateTimeFormat("en-GB", { timeZone: raw });
      return raw;
    }
  } catch {}
  return "Africa/Lagos";
};

/** ?t=<id>: one conversation; otherwise the list, and this month's spending against the limit. */
export async function GET(request: NextRequest) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const id = request.nextUrl.searchParams.get("t");
  if (id) {
    const view = await threadView(id);
    return view ? NextResponse.json(view, { headers: { "cache-control": "no-store" } }) : NextResponse.json({ error: "That conversation is gone." }, { status: 404 });
  }
  const [threads, state] = await Promise.all([listThreads(), coachState(zone(request.headers.get("x-tz")))]);
  return NextResponse.json({ threads, state }, { headers: { "cache-control": "no-store" } });
}

const Ask = z.object({ threadId: z.string().max(64).nullish(), text: z.string().trim().min(1).max(4000) });

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const body = Ask.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Ask a question of up to 4,000 characters." }, { status: 400 });
  const tz = zone(request.headers.get("x-tz"));
  // The record is built in his local time, like the rest of the data.
  process.env.TZ = tz;
  try {
    const stream = await coachTurn({ ...body.data, tz });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof CoachError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[siege] coach:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The coach could not answer. Ask again." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const id = request.nextUrl.searchParams.get("t");
  if (!id) return NextResponse.json({ error: "Which conversation?" }, { status: 400 });
  await transaction(() => deleteThread(id));
  return NextResponse.json({ ok: true });
}
