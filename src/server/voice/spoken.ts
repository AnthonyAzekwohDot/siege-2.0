// The checks every line Claude writes for Siege passes before he hears or reads it. Its numbers must be
// ones the app gave Claude; a line that breaks a rule is dropped, and the app's own words stand instead.
// A guard, not a proof: a number the facts hold elsewhere can still be put in the wrong place, so the
// review checks each lift's sentence against that lift's own numbers (src/server/coach/review.ts).
import { numbersIn } from "@/lib/session-facts";

const DASHES = /\s*[\u2013\u2014]\s*/g;
// Numbers written as words are read as digits before the check, so "three sets" is checked as 3; the line
// itself keeps its words (a speech service says either the same).
const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const TENS_RE = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const UNITS_RE = Object.keys(UNITS).join("|");
const asDigits = (t: string) =>
  t
    .replace(new RegExp(`\\b(${TENS_RE})[\\s-]+(one|two|three|four|five|six|seven|eight|nine)\\b`, "gi"), (_, a: string, b: string) => String(TENS[a.toLowerCase()] + UNITS[b.toLowerCase()]))
    .replace(new RegExp(`\\b(${TENS_RE})\\b`, "gi"), (w: string) => String(TENS[w.toLowerCase()]))
    .replace(new RegExp(`\\b(${UNITS_RE})\\b`, "gi"), (w: string) => String(UNITS[w.toLowerCase()]))
    // "17 and a half kilos" is 17.5, as the facts write it; never 17.
    .replace(/\b(\d+) and a half\b/gi, "$1.5");
// His own weight, health and medicines. "Bodyweight", one word, is a kind of exercise (Dead Bug, push-ups) and is fine.
const PRIVATE = /asthma|inhaler|medic|body weight|weigh-?in|\bweigh\b|goal weight/i;

export type Checked = { line: string } | { dropped: string };

/** Numbers in forms the facts never hold: a percentage, a clock time or a count past the words read above
 *  is a number worked out, not read. */
function formCheck(t: string): string | null {
  if (/%|\bper ?cent\b/i.test(t)) return "percentage";
  if (/\d:\d/.test(t)) return "clock time";
  const big = t.match(/\b(hundred|thousand)\b/i);
  return big ? `number word ${big[0]}` : null;
}

function numbersCheck(t: string, allowed: Set<number>, loggedSeconds: boolean): string | null {
  const flat = t.replace(/(\d),(?=\d{3}\b)/g, "$1");
  for (const m of flat.matchAll(/(\d+(?:\.\d+)?)(\s+seconds?\b)?/gi)) {
    const n = Number(m[1]);
    // A few seconds of tempo ("3 seconds down") is coaching, not a claim about his log. A review may also
    // quote the seconds its facts hold (the time between ticks); a voice line may not.
    const ok = m[2] ? n <= 10 || (loggedSeconds && allowed.has(n)) : allowed.has(n);
    if (!ok) return `number ${m[0].trim()}`;
  }
  return null;
}

/** For the ear: no symbols, no dashes, nothing private, only allowed numbers. `words`: numbers written as
 *  words are checked too (the voice script's lines, written as digits, leave them alone as before). */
export function spokenCheck(line: string, allowed: Set<number>, limits = { chars: 260, words: 45 }, words = false, loggedSeconds = false): Checked {
  const t = line.replace(DASHES, ", ").replace(/\s+/g, " ").trim();
  if (!t || t.length > limits.chars || t.split(" ").length > limits.words) return { dropped: "length" };
  const symbol = t.match(/[()\/;%&+=<>#*_]/);
  if (symbol) return { dropped: `symbol ${symbol[0]}` };
  if (PRIVATE.test(t)) return { dropped: "private" };
  const bad = formCheck(t) ?? numbersCheck(words ? asDigits(t) : t, allowed, loggedSeconds);
  return bad ? { dropped: bad } : { line: t };
}

/** For the screen: symbols are fine, dashes are turned into commas, every number (in digits or words) must
 *  be an allowed one. */
export function writtenCheck(line: string, allowed: Set<number>, chars = 400): Checked {
  const t = line.replace(DASHES, ", ").replace(/\s+/g, " ").trim();
  if (!t || t.length > chars) return { dropped: "length" };
  const bad = formCheck(t) ?? numbersCheck(asDigits(t), allowed, true);
  return bad ? { dropped: bad } : { line: t };
}

/** The numbers a text gave Claude. */
export const allowedFrom = (...texts: string[]) => new Set(texts.flatMap(numbersIn));
