import { NextRequest, NextResponse } from "next/server";
import { sameOriginGuard } from "@/lib/api-guard";
import { redeemCode, setSessionCookie } from "@/server/auth";

export const dynamic = "force-dynamic";

/** A code for a session cookie on this device. */
export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const body = (await request.json().catch(() => null)) as { code?: unknown; label?: unknown } | null;
  if (typeof body?.code !== "string" || body.code.length > 20) return NextResponse.json({ error: "Type the code." }, { status: 400 });
  const r = await redeemCode(request, body.code, typeof body.label === "string" ? body.label : "This device");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  const res = NextResponse.json({ ok: true });
  setSessionCookie(res, request, r.token);
  return res;
}
