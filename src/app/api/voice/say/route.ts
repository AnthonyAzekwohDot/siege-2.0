import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOriginGuard } from "@/lib/api-guard";
import { enforceSpeechLimit } from "@/lib/rate-limit";
import { requireSession } from "@/server/auth";
import { DEFAULT_VOICE, SpeechUnavailable, synthesise, VOICES } from "@/server/voice/speech";

// One spoken line for the voice coach, as MP3. A 503 carries the reason (no credits, refused, no answer)
// and the phone speaks the line in its own voice instead.

export const dynamic = "force-dynamic";

const Say = z.object({ text: z.string().trim().min(1).max(320), voice: z.enum(VOICES).default(DEFAULT_VOICE) });

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const body = Say.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "A line of up to 320 characters, in one of the coach's voices." }, { status: 400 });
  const limited = await enforceSpeechLimit(request);
  if (limited) return limited;
  try {
    const audio = await synthesise(body.data.text, body.data.voice);
    return new Response(audio, { headers: { "content-type": "audio/mpeg", "cache-control": "private, no-store" } });
  } catch (e) {
    const reason = e instanceof SpeechUnavailable ? e.reason : "failed";
    if (reason === "failed") console.error("[siege] voice: speech failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "The natural voice did not answer.", reason }, { status: 503 });
  }
}
