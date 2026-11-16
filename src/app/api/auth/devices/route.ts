import { NextRequest, NextResponse } from "next/server";
import { sameOriginGuard } from "@/lib/api-guard";
import { COOKIE, createPairingCode, listSessions, requireSession, revokeSession } from "@/server/auth";

export const dynamic = "force-dynamic";

/** The devices signed in, this one marked. */
export async function GET(request: NextRequest) {
  const s = await requireSession(request);
  if (s instanceof NextResponse) return s;
  const devices = (await listSessions()).map((d) => ({ ...d, current: d.id === s.id }));
  return NextResponse.json({ devices }, { headers: { "cache-control": "no-store" } });
}

/** { action: "code" } makes a code for another device; "remove" signs one out; "signout" signs out this one. */
export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const s = await requireSession(request);
  if (s instanceof NextResponse) return s;
  const body = (await request.json().catch(() => null)) as { action?: string; id?: string } | null;
  if (body?.action === "code") return NextResponse.json(await createPairingCode(), { headers: { "cache-control": "no-store" } });
  if (body?.action === "remove" && typeof body.id === "string") {
    await revokeSession(body.id);
    return NextResponse.json({ ok: true });
  }
  if (body?.action === "signout") {
    await revokeSession(s.id);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  }
  return NextResponse.json({ error: "Unknown request." }, { status: 400 });
}
