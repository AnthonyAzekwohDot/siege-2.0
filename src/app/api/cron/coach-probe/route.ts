import { createHash, timingSafeEqual } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { MODEL } from "@/server/coach/turn";

// Proves a deployment's Claude key with one tiny call that carries none of his data. Bearer CRON_SECRET.
// `key` is the first 8 hex of the key's SHA-256, so it can be checked against the key file without being read.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const got = req.headers.get("authorization") ?? "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return new Response("unauthorised", { status: 401 });
  }
  const raw = (process.env.ANTHROPIC_API_KEY ?? "").trim();
  const key = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  if (!raw) return Response.json({ ok: false, reason: "no key", key });
  const t = Date.now();
  try {
    const r = await new Anthropic({ timeout: 30_000, maxRetries: 0 }).messages.create({ model: MODEL, max_tokens: 16, messages: [{ role: "user", content: "Reply with the single word: ready" }] });
    const text = r.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim().slice(0, 20);
    return Response.json({ ok: true, model: r.model, text, ms: Date.now() - t, key });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Anthropic.APIError ? `HTTP ${e.status}` : "no answer", ms: Date.now() - t, key });
  }
}
