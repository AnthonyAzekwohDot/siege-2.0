// What a call cost, for the monthly limit. Copied from ATELIER's ledger (src/lib/ai/cost.ts), same prices.

/** Dollars per million tokens, from the Claude API price list (November 2026). A refused request can be
 *  rerun on a fallback model, so an unknown model is priced high: the limit must never undercount. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
const UNKNOWN = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Cost in millionths of a dollar (tokens times dollars per million is exactly that), priced at the
 *  most expensive model that took part in the call. */
export function costMicros(models: string[], u: UsageLike): number {
  const price = (models.length ? models : ['claude-opus-5-5'])
    .map((m) => PRICES[m] ?? UNKNOWN)
    .reduce((a, b) => (b.output > a.output ? b : a));
  return Math.ceil(
    (u.input_tokens ?? 0) * price.input +
      (u.output_tokens ?? 0) * price.output +
      (u.cache_read_input_tokens ?? 0) * price.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * price.cacheWrite,
  );
}

/** "$0.07", "$12.40". */
export function dollars(micros: number): string {
  return `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;
}

/** The monthly limit is reached once spending meets it; one call already under way may finish past it. */
export function overCap(spentMicros: number, capCents: number): boolean {
  return spentMicros >= capCents * 10_000;
}
