// The coach: Claude, reading his record, answering one question at a time. Ported from ATELIER's coach
// (src/lib/ai/coach.ts there), which runs in production: conversations replay exactly as they happened
// (instructions and record frozen at the start, a newer record appended as a system message), every call
// reserves its worst case under the writer lock before anything is sent, and settles to what it cost.
import Anthropic from "@anthropic-ai/sdk";
import { waitUntil } from "@vercel/functions";
import { query, transaction } from "@/server/db";
import { COACH_INSTRUCTIONS } from "./instructions";
import { buildRecord } from "./record";
import { callCostMicros, dollars, fits, worstCaseMicros, type UsageLike } from "./cost";

export const MODEL = "claude-opus-5-5";
const BETAS = ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"] as const;
/** The models `fallbacks: "default"` may hand a refused question to (it picks one): Opus 5.5's
 *  allowed_fallback_models on /v1/models (16 Nov 2026). The dearest is priced into the reservation; a model
 *  not listed is still recorded, at a high price, when it answers. */
const FALLBACK_MODELS = ["claude-opus-4-8", "claude-opus-5"];
const MAX_TOKENS = 8_000; // thinking included; the answers are a few lines
/** A conversation past this size is closed (start a new one), which keeps every call and its reservation bounded. */
const MAX_REQUEST_BYTES = 120_000;
/** The function may run 300 s. The call is stopped at 240 s, with no retry, so its end is always recorded. */
const DEADLINE_MS = 240_000;
const UPDATE_PREFACE = "His record has changed since this conversation began. The current record:\n\n";

export class CoachError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const coachConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  if (!coachConfigured()) throw new CoachError(503, "The coach is not connected: the server has no Claude API key.");
  client ??= new Anthropic({ timeout: 120_000, maxRetries: 0 });
  return client;
}

export interface CoachState {
  enabled: boolean;
  capCents: number;
  spentMicros: number;
  configured: boolean;
}

/** This month's spending is counted from the first of the month in his time zone. */
export async function coachState(tz: string): Promise<CoachState> {
  const [p, s] = await Promise.all([
    query<{ coach_enabled: boolean; coach_cap_cents: number }>("select coach_enabled, coach_cap_cents from user_profiles where id = 'default-user'"),
    query<{ m: string }>("select coalesce(sum(cost_micros), 0)::bigint as m from coach_usage where created_at >= (date_trunc('month', now() at time zone $1) at time zone $1)", [tz]),
  ]);
  return {
    enabled: p.rows[0]?.coach_enabled ?? true,
    capCents: p.rows[0]?.coach_cap_cents ?? 1000,
    spentMicros: Number(s.rows[0]?.m ?? 0),
    configured: coachConfigured(),
  };
}

async function settle(usageId: string, s: { model: string; usage?: UsageLike; cost: number; ok: boolean; error?: string | null; note?: string | null }) {
  await query(
    `update coach_usage set model = $2, input_tokens = $3, output_tokens = $4, cache_read_tokens = $5, cache_write_tokens = $6,
            cost_micros = $7, ok = $8, error = $9, note = $10 where id = $1`,
    [usageId, s.model, s.usage?.input_tokens ?? 0, s.usage?.output_tokens ?? 0, s.usage?.cache_read_input_tokens ?? 0, s.usage?.cache_creation_input_tokens ?? 0, s.cost, s.ok, s.error?.slice(0, 300) ?? null, s.note?.slice(0, 300) ?? null],
  );
}

function explain(e: unknown): string {
  if (e instanceof Anthropic.APIUserAbortError) return "The coach took too long to answer. Ask again.";
  if (e instanceof Anthropic.APIError) {
    if (e.status === 401) return "The coach's Claude key was refused.";
    if (e.status === 429) return "Claude is busy right now. Ask again in a minute.";
    if (e.status && e.status >= 500) return "Claude did not answer. Ask again in a minute.";
    return `Claude refused the request (${e.status}).`;
  }
  return "The coach could not answer. Ask again.";
}

const titleOf = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
};

interface ThreadRow {
  id: string;
  title: string;
  system: Anthropic.Beta.BetaTextBlockParam[];
  record_hash: string | null;
  busy_until: string | null;
}

/** One question: stores it, streams the answer as NDJSON lines ({t:'thread'|'text'|'done'|'error'}), stores the answer when it completes, even if the page closed. */
export async function coachTurn(input: { threadId?: string | null; text: string; tz: string }): Promise<ReadableStream<Uint8Array>> {
  const prepared = await transaction(async () => {
    const state = await coachState(input.tz);
    if (!state.enabled) throw new CoachError(409, "The coach is off. Turn it on in Settings.");
    if (!state.configured) throw new CoachError(503, "The coach is not connected: the server has no Claude API key.");
    if (!fits(state.spentMicros, 0, state.capCents)) throw new CoachError(402, "This month's coach limit is reached. Raise it in Settings, or wait for the month to turn.");
    // A call whose function was stopped before it settled keeps its reserved cost, marked as such.
    await query("update coach_usage set ok = false, error = 'abandoned', note = 'the call never settled; its reserved cost is kept' where ok is null and created_at < now() - interval '10 minutes'");
    const record = await buildRecord(input.tz);
    let thread: ThreadRow;
    if (input.threadId) {
      const r = await query<ThreadRow>("select id, title, system, record_hash, busy_until from coach_thread where id = $1 for update", [input.threadId]);
      if (!r.rows[0]) throw new CoachError(404, "That conversation is gone.");
      thread = r.rows[0];
      if (thread.busy_until && Date.parse(thread.busy_until) > Date.now()) throw new CoachError(409, "The coach is still answering the last question.");
      if (thread.busy_until) {
        // The last turn never finished (its function was stopped), so its question was never answered: it is
        // set aside, and the current record is sent again, since the update that turn carried is set aside too.
        await query(
          "update coach_message set note = 'unanswered' where thread_id = $1 and role <> 'assistant' and note is distinct from 'unanswered' and seq > (select coalesce(max(seq), 0) from coach_message where thread_id = $1 and role = 'assistant')",
          [thread.id],
        );
        thread.record_hash = null;
      }
    } else {
      const system = [
        { type: "text" as const, text: COACH_INSTRUCTIONS, cache_control: { type: "ephemeral" as const } },
        { type: "text" as const, text: `# His record\n\n${record.text}` },
      ];
      const r = await query<ThreadRow>("insert into coach_thread (title, system, record_hash) values ($1, $2::jsonb, $3) returning id, title, system, record_hash, busy_until", [titleOf(input.text), JSON.stringify(system), record.hash]);
      thread = r.rows[0];
    }
    const before = Number((await query<{ n: number }>("select coalesce(max(seq), 0)::int as n from coach_message where thread_id = $1", [thread.id])).rows[0].n);
    let seq = before;
    const asked = `Asked ${new Intl.DateTimeFormat("en-GB", { timeZone: input.tz, weekday: "long", hour: "2-digit", minute: "2-digit" }).format(new Date())}.`;
    await query("insert into coach_message (thread_id, seq, role, content) values ($1, $2, 'user', $3::jsonb)", [thread.id, ++seq, JSON.stringify([{ type: "text", text: asked }, { type: "text", text: input.text }])]);
    if (input.threadId && record.hash !== thread.record_hash) {
      await query("insert into coach_message (thread_id, seq, role, content) values ($1, $2, 'system', $3::jsonb)", [thread.id, ++seq, JSON.stringify(UPDATE_PREFACE + record.text)]);
    }
    await query("update coach_thread set busy_until = now() + interval '5 minutes', updated_at = now(), record_hash = $2 where id = $1", [thread.id, record.hash]);
    const rows = (await query<{ role: "user" | "assistant" | "system"; content: unknown }>("select role, content from coach_message where thread_id = $1 and note is distinct from 'unanswered' order by seq", [thread.id])).rows;
    // The worst case is reserved last, once every check has passed, in the same transaction. The month's
    // spending already counts every call under way at its own reservation.
    const requestBytes = Buffer.byteLength(JSON.stringify(thread.system)) + Buffer.byteLength(JSON.stringify(rows));
    if (requestBytes > MAX_REQUEST_BYTES) throw new CoachError(413, "This conversation has grown long. Start a new one with New.");
    const reserve = worstCaseMicros(requestBytes, MAX_TOKENS, MODEL, FALLBACK_MODELS);
    if (!fits(state.spentMicros, reserve, state.capCents)) {
      throw new CoachError(402, `This question could take the month past its coach limit (${dollars(state.spentMicros)} of ${dollars(state.capCents * 10_000)} used). Raise the limit in Settings, or wait for the month to turn.`);
    }
    const usage = await query<{ id: string }>("insert into coach_usage (model, cost_micros, ok) values ($1, $2, null) returning id", [MODEL, reserve]);
    return { thread, rows, before, previousHash: thread.record_hash, usageId: usage.rows[0].id, reserve };
  });

  const { thread } = prepared;
  const messages = prepared.rows.map((r) => (r.role === "system" ? { role: "system" as const, content: r.content as string } : { role: r.role, content: r.content })) as Anthropic.Beta.MessageCreateParams["messages"];

  const enc = new TextEncoder();
  let open = true;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      open = false; // the page went away; the answer is still finished and stored
    },
  });
  const send = (o: object) => {
    if (!open) return;
    try {
      controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
    } catch {
      open = false;
    }
  };
  const close = () => {
    if (!open) return;
    open = false;
    try {
      controller.close();
    } catch {
      /* already closed */
    }
  };
  const log = (what: string) => (e: unknown) => console.error(`[siege] coach: ${what}`, e instanceof Error ? e.message : e);
  // This turn's question (and any record update) is set aside, and the conversation released.
  const setAside = () =>
    transaction(async () => {
      await query("update coach_message set note = 'unanswered' where thread_id = $1 and seq > $2 and role <> 'assistant'", [thread.id, prepared.before]);
      await query("update coach_thread set busy_until = null, record_hash = $2 where id = $1", [thread.id, prepared.previousHash]);
    }).catch(log("could not set the turn aside"));

  const work = (async () => {
    send({ t: "thread", id: thread.id, title: thread.title });
    let final: Anthropic.Beta.BetaMessage;
    try {
      const stream = anthropic().beta.messages.stream(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          betas: [...BETAS],
          fallbacks: "default",
          thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
          output_config: { effort: "low" },
          cache_control: { type: "ephemeral" },
          system: thread.system,
          messages,
        },
        { signal: AbortSignal.timeout(DEADLINE_MS) },
      );
      for await (const ev of stream) {
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") send({ t: "text", d: ev.delta.text });
      }
      final = await stream.finalMessage();
    } catch (e) {
      const message = explain(e);
      // Only a refusal by HTTP status (the API turned the request away before a model ran) is known to cost
      // nothing. Anything else (a stream cut after thinking or text, a timeout, the deadline) may have been
      // billed with no usage to say how much, so it keeps its whole reservation.
      const refusedUnrun = e instanceof Anthropic.APIError && typeof e.status === "number";
      await settle(prepared.usageId, {
        model: MODEL,
        cost: refusedUnrun ? 0 : prepared.reserve,
        ok: false,
        error: `${e instanceof Error ? e.name : "error"}: ${message}`,
        note: refusedUnrun ? null : "ended without its usage; the reserved cost is kept",
      }).catch(log("could not settle a failed call"));
      await setAside();
      send({ t: "error", message });
      close();
      return;
    }

    const cost = callCostMicros(MODEL, final);
    const refused = final.stop_reason === "refusal";
    await settle(prepared.usageId, { model: final.model, usage: final.usage, cost, ok: !refused, error: refused ? "refusal" : null }).catch(log("could not settle a call"));
    if (refused) {
      await setAside();
      send({ t: "error", message: "The coach declined to answer that one." });
      close();
      return;
    }
    try {
      await transaction(async () => {
        const nNow = Number((await query<{ n: number }>("select coalesce(max(seq), 0)::int as n from coach_message where thread_id = $1", [thread.id])).rows[0].n);
        await query("insert into coach_message (thread_id, seq, role, content, note) values ($1, $2, 'assistant', $3::jsonb, $4)", [thread.id, nNow + 1, JSON.stringify(final.content), final.stop_reason === "max_tokens" ? "cut short" : null]);
        await query("update coach_thread set busy_until = null, updated_at = now() where id = $1", [thread.id]);
      });
      send({ t: "done", cost, note: final.stop_reason === "max_tokens" ? "cut short" : null });
    } catch (e) {
      log("answer not stored")(e);
      await setAside();
      send({ t: "error", message: "The answer arrived but could not be saved. Ask again." });
    }
    close();
  })();
  waitUntil(work);
  return body;
}

/** The text a person sees for one stored message: the question without its time stamp, or the answer's text. */
function shown(role: string, content: unknown): string {
  if (role === "system") return "";
  const blocks = Array.isArray(content) ? (content as { type: string; text?: string }[]) : [];
  const texts = blocks.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string);
  return (role === "user" ? texts.slice(1) : texts).join("\n").trim();
}

export async function listThreads() {
  const r = await query<{ id: string; title: string; updated_at: string }>("select id, title, updated_at from coach_thread order by updated_at desc limit 30");
  return r.rows;
}

export async function threadView(id: string) {
  const t = await query<{ id: string; title: string }>("select id, title from coach_thread where id = $1", [id]);
  if (!t.rows[0]) return null;
  const m = await query<{ seq: number; role: string; content: unknown; note: string | null }>("select seq, role, content, note from coach_message where thread_id = $1 order by seq", [id]);
  return {
    ...t.rows[0],
    messages: m.rows
      .filter((x) => x.role !== "system" && x.note !== "unanswered")
      .map((x) => ({ seq: x.seq, role: x.role as "user" | "assistant", text: shown(x.role, x.content), note: x.note })),
  };
}

export async function deleteThread(id: string) {
  await query("delete from coach_thread where id = $1", [id]);
}
