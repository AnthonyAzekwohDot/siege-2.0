import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { sameOriginGuard } from "@/lib/api-guard";
import { requireSession } from "@/server/auth";

// Artefact photos (session diary and benchmarks). Kept in Siege's private Blob store and served back
// through /api/artefacts/<path>, never at a public storage address.

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };
const MAX_BYTES = 4_000_000; // under Vercel's 4.5MB request limit; the app shrinks photos before sending

export async function POST(request: NextRequest) {
  const blocked = sameOriginGuard(request);
  if (blocked) return blocked;
  const session = await requireSession(request);
  if (session instanceof NextResponse) return session;
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const prefix = String(form?.get("prefix") ?? "");
  if (!(file instanceof Blob) || !["sessions", "benchmarks"].includes(prefix)) {
    return NextResponse.json({ error: "No photo received." }, { status: 400 });
  }
  const ext = TYPES[file.type];
  if (!ext) return NextResponse.json({ error: "That file is not a photo Siege can keep." }, { status: 415 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "Image is too large. Try a smaller photo." }, { status: 413 });
  const path = `artefacts/${prefix}/${crypto.randomUUID()}.${ext}`;
  await put(path, file, { access: "private", contentType: file.type, addRandomSuffix: false });
  return NextResponse.json({ url: `/api/${path}` });
}
