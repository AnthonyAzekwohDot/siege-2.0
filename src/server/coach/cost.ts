// What a call costs, for the monthly limit. Prices as in ATELIER's ledger (src/lib/ai/cost.ts there).

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Dollars per million tokens, from the Claude API price list (November 2026). */
const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
/** A model not listed is priced high: the limit must never undercount. */
const UNKNOWN: Price = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };
const priceOf = (model: string | null | undefined): Price => (model ? PRICES[model] : undefined) ?? UNKNOWN;

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}
interface Iteration extends UsageLike {
  type?: string;
  model?: string | null;
}

const micros = (p: Price, u: UsageLike) =>
  Math.ceil(
    (u.input_tokens ?? 0) * p.input +
      (u.output_tokens ?? 0) * p.output +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite,
  );

/** What one call cost, in millionths of a dollar. With fallbacks, `usage.iterations` lists every attempt
 *  (a refused attempt can bill too), each at its own model's prices; the top-level usage covers only the
 *  attempt that answered. Without iterations: the top-level usage at the dearer of the two models. */
export function callCostMicros(requested: string, final: { model: string; usage: UsageLike & { iterations?: Iteration[] | null } }): number {
  const its = final.usage.iterations;
  if (its?.length) return its.reduce((sum, it) => sum + micros(priceOf(it.model ?? requested), it), 0);
  const p = [priceOf(requested), priceOf(final.model)].reduce((a, b) => (b.output > a.output ? b : a));
  return micros(p, final.usage);
}

/** Tokens the API may add around a request (role markers, the thinking set-up). */
const OVERHEAD_TOKENS = 4_000;

/** The most one call can cost. Every model that may take part (the one asked for, then each allowed
 *  fallback; entries are distinct, so one attempt each) reads the whole request as cache writes and writes
 *  max_tokens, at the dearest of their prices. A token is at least one byte, so the request's size in bytes
 *  bounds its tokens. */
export function worstCaseMicros(requestBytes: number, maxTokens: number, models: string[]): number {
  const p = models.map(priceOf);
  const inRate = Math.max(...p.map((x) => Math.max(x.input, x.cacheWrite)));
  const outRate = Math.max(...p.map((x) => x.output));
  return models.length * Math.ceil((requestBytes + OVERHEAD_TOKENS) * inRate + maxTokens * outRate);
}

/** Whether a call reserved at `reserveMicros` fits under the month's limit. Calls under way count at
 *  their reservation, so what is settled can never pass the limit. */
export function fits(spentMicros: number, reserveMicros: number, capCents: number): boolean {
  return spentMicros + reserveMicros <= capCents * 10_000;
}

/** "$0.07", "$12.40". */
export function dollars(micros: number): string {
  return `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;
}
