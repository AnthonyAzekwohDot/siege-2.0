import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOriginGuard } from "@/lib/api-guard";
import { requireSession } from "@/server/auth";
import { query } from "@/server/db";

// What a phone found when a voice session started: whether audio unlocked, the screen stayed awake, the
// music could be ducked, and the first line played to its end. So a first try on the iPhone reports itself.
// The last 100 are kept.

export const dynamic = "force-dynamic";

const Report = z.object({
  unlocked: z.boolean(),
  firstPlay: z.enum(["ended", "error", "timeout", "device-voice", "muted", "none"]),
  ms: z.number().int().min(0).max(120_000),
  wakeLock: z.enum(["held", "refused", "unsupported"]),
  audioSession: z.string().max(30).nullable(),
  natural: z.boolean(),
  naturalReason: z.string().max(40).nullable(),
  voice: z.string().max(20),
  standalone: z.boolean(),
  ua: z.string().max(200),
});

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const body = Report.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Not a voice report." }, { status: 400 });
  await query("insert into voice_report (device, data) values ($1, $2::jsonb)", [session.label, JSON.stringify(body.data)]);
  await query("delete from voice_report where id not in (select id from voice_report order by at desc limit 100)");
  console.log("[siege] voice report", JSON.stringify(body.data));
  return new NextResponse(null, { status: 204 });
}
