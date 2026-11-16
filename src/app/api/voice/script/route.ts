import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOriginGuard } from "@/lib/api-guard";
import { WORKOUT_SCHEDULE } from "@/lib/constants";
import { requireSession } from "@/server/auth";
import { writeScript } from "@/server/voice/script";
import { withZone, zoneFrom } from "@/server/zone";

// The voice coach's lines for today's workout. The phone sends the numbers its screen shows for each
// exercise; only today's own exercises are accepted. Always 200 with { lines } or { lines: null, reason }:
// without lines the session runs on its set calls.

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const num = z.number().min(0).max(500).nullable();
const Plan = z.object({
  plan: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        reps: z.string().max(20),
        bodyweight: z.boolean(),
        last: z.string().max(200).nullable(),
        levelUp: z.boolean(),
        sets: z.array(z.object({ load: num, reps: num })).min(1).max(12),
      }),
    )
    .min(1)
    .max(12),
});

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const body = Plan.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Send today's plan." }, { status: 400 });
  const tz = zoneFrom(request.headers.get("x-tz"));
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long" }).format(new Date()).toLowerCase();
  // Exactly today's exercises, each once, in the programme's order: nothing more, less, or from another day.
  const today = (WORKOUT_SCHEDULE.find((d) => d.day === weekday)?.exercises ?? []).map((e) => e.name);
  const sent = body.data.plan.map((p) => p.name);
  if (sent.length !== today.length || sent.some((n, i) => n !== today[i])) return NextResponse.json({ error: "That is not today's workout." }, { status: 400 });
  const result = await withZone(tz, () => writeScript(tz, body.data.plan));
  return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
}
