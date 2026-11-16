// The coach's monthly budget, shared by every Claude call Siege makes (the chat coach and the voice coach's
// session lines). Each call is admitted under the writers' lock, reserves its worst case before anything is
// sent, and settles to what it cost; calls under way count at their reservation, so what is settled can
// never pass the month's limit.
import Anthropic from "@anthropic-ai/sdk";
import { query } from "@/server/db";
import { dollars, fits, worstCaseMicros, type UsageLike } from "./cost";

export class CoachError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const coachConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);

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

/** Inside a transaction, first: off, not connected, or a month already at its limit, and the call stops here. */
export async function admit(tz: string): Promise<CoachState> {
  const state = await coachState(tz);
  if (!state.enabled) throw new CoachError(409, "The coach is off. Turn it on in Settings.");
  if (!state.configured) throw new CoachError(503, "The coach is not connected: the server has no Claude API key.");
  if (!fits(state.spentMicros, 0, state.capCents)) throw new CoachError(402, "This month's coach limit is reached. Raise it in Settings, or wait for the month to turn.");
  // A call whose function was stopped before it settled keeps its reserved cost, marked as such.
  await query("update coach_usage set ok = false, error = 'abandoned', note = 'the call never settled; its reserved cost is kept' where ok is null and created_at < now() - interval '10 minutes'");
  return state;
}

/** In the same transaction, last: reserves the call's worst case, or refuses it if that could pass the limit. */
export async function reserve(
  state: CoachState,
  call: { model: string; requestBytes: number; maxTokens: number; fallbacks: string[]; what: string },
): Promise<{ usageId: string; reserve: number }> {
  const amount = worstCaseMicros(call.requestBytes, call.maxTokens, call.model, call.fallbacks);
  if (!fits(state.spentMicros, amount, state.capCents)) {
    throw new CoachError(402, `This ${call.what} could take the month past its coach limit (${dollars(state.spentMicros)} of ${dollars(state.capCents * 10_000)} used). Raise the limit in Settings, or wait for the month to turn.`);
  }
  const usage = await query<{ id: string }>("insert into coach_usage (model, cost_micros, ok) values ($1, $2, null) returning id", [call.model, amount]);
  return { usageId: usage.rows[0].id, reserve: amount };
}

export async function settle(usageId: string, s: { model: string; usage?: UsageLike; cost: number; ok: boolean; error?: string | null; note?: string | null }) {
  await query(
    `update coach_usage set model = $2, input_tokens = $3, output_tokens = $4, cache_read_tokens = $5, cache_write_tokens = $6,
            cost_micros = $7, ok = $8, error = $9, note = $10 where id = $1`,
    [usageId, s.model, s.usage?.input_tokens ?? 0, s.usage?.output_tokens ?? 0, s.usage?.cache_read_input_tokens ?? 0, s.usage?.cache_creation_input_tokens ?? 0, s.cost, s.ok, s.error?.slice(0, 300) ?? null, s.note?.slice(0, 300) ?? null],
  );
}

/** What a failed call is charged. Only a refusal by HTTP status (the API turned the request away before a
 *  model ran) is known to cost nothing. Anything else (a stream cut after thinking or text, a timeout, the
 *  deadline) may have been billed with no usage to say how much, so it keeps its whole reservation. */
export function failureCharge(e: unknown, reserved: number): { cost: number; note: string | null } {
  const refusedUnrun = e instanceof Anthropic.APIError && typeof e.status === "number";
  return refusedUnrun ? { cost: 0, note: null } : { cost: reserved, note: "ended without its usage; the reserved cost is kept" };
}
