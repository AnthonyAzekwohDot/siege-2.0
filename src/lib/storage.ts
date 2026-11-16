// Artefact photos (session diary and benchmarks). Before 16 Nov 2026 these went to a public Supabase
// bucket, original files and all; now each photo is shrunk and re-encoded on the device (which also
// drops the location an iPhone writes into every photo), then kept in Siege's private store and served
// back through the app.

const MAX_INPUT_BYTES = 25_000_000; // a phone photo; anything bigger is not one
const MAX_EDGE = 2048;

/** The photo as a JPEG no larger than 2048px on its long edge, or the original if this browser cannot read it. */
async function shrink(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), "image/jpeg", 0.85));
}

/**
 * Upload an artefact image and return the address it is shown from.
 * @param prefix "sessions" or "benchmarks".
 */
export async function uploadArtefact(file: File | Blob, prefix: string): Promise<string> {
  if (file.size > MAX_INPUT_BYTES) throw new Error("Image is too large. Try a smaller photo.");
  const photo = await shrink(file);
  const form = new FormData();
  form.append("file", photo, "photo");
  form.append("prefix", prefix);
  const r = await fetch("/api/artefacts", { method: "POST", body: form });
  const body = (await r.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!r.ok || !body?.url) throw new Error(body?.error ?? "The photo could not be saved. Try again.");
  return body.url;
}
