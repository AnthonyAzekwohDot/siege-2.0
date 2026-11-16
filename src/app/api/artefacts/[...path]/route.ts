import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/server/auth";
import { get } from "@vercel/blob";

// One artefact photo from the private Blob store. Paths are random and never reused, so a browser may
// keep its copy for good.

export const dynamic = "force-dynamic";

const PATH = /^(sessions|benchmarks)\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif)$/;

export async function GET(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const path = (await ctx.params).path.join("/");
  if (!PATH.test(path)) return new Response("Not found", { status: 404 });
  const blob = await get(`artefacts/${path}`, { access: "private" }).catch(() => null);
  if (!blob || blob.statusCode !== 200 || !blob.stream) return new Response("Not found", { status: 404 });
  return new Response(blob.stream, {
    headers: {
      "content-type": blob.blob.contentType ?? "image/jpeg",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
