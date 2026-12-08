import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/server/auth";
import { get } from "@vercel/blob";

// One artefact photo from the private Blob store. A browser may keep its copy but must ask before each
// use (no-cache), so a device that has been signed out cannot reopen a photo from its cache. Paths are
// random and never reused, so the path is the version: a device still signed in gets a 304 without the
// photo being fetched again.

export const dynamic = "force-dynamic";

const PATH = /^(sessions|benchmarks)\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif)$/;

export async function GET(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const path = (await ctx.params).path.join("/");
  if (!PATH.test(path)) return new Response("Not found", { status: 404 });
  const etag = `"${path.replace(/[^0-9a-z.-]/g, "-")}"`;
  const cache = { "cache-control": "private, no-cache", etag, "x-content-type-options": "nosniff" };
  if (request.headers.get("if-none-match")?.split(",").some((v) => v.trim() === etag)) return new Response(null, { status: 304, headers: cache });
  const blob = await get(`artefacts/${path}`, { access: "private" }).catch(() => null);
  if (!blob || blob.statusCode !== 200 || !blob.stream) return new Response("Not found", { status: 404 });
  return new Response(blob.stream, {
    headers: { "content-type": blob.blob.contentType ?? "image/jpeg", ...cache },
  });
}
