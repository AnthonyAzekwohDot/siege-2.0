// The voice coach's lines for a session: one line per exercise, written by Claude from his record and the
// exact numbers on his screen, said as each exercise begins. Everything else the coach says (set calls,
// the rest countdown, the wrap-up) is built on the phone from the same numbers, so the voice and the
// screen can never disagree. Paid from the coach's monthly budget; when the coach is off or the budget is
// spent, the session runs on the set calls alone.
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { transaction } from "@/server/db";
import { admit, CoachError, failureCharge, reserve, settle } from "@/server/coach/budget";
import { callCostMicros } from "@/server/coach/cost";
import { buildRecord } from "@/server/coach/record";
import { anthropic, MODEL } from "@/server/coach/turn";

export interface PlanExercise {
  name: string;
  reps: string;
  bodyweight: boolean;
  last: string | null;
  levelUp: boolean;
  sets: { load: number | null; reps: number | null }[];
}

const MAX_TOKENS = 3_000; // thinking included; the lines are short
const DEADLINE_MS = 60_000;

const INSTRUCTIONS = `You write what Siege's voice coach says aloud as Anthony starts each exercise of today's workout. He hears it through his phone in the middle of a session, between sets, often with music playing.

For each exercise in TODAY'S PLAN, write the one line he hears just before its first set:
- Start with the exercise's name as he would say it ("Goblet squat.").
- Then what to hit today, taken from that exercise's numbers in the plan (they are exactly what his screen shows), and how it compares with his last session when the plan gives one.
- Then at most one short cue on form or tempo that suits this lift.
- Two or three short sentences, under 35 words in all. Written for the ear: no lists, no symbols, no brackets, no abbreviations ("kilos", not "kg"); numbers as digits.
- British English. Never use a dash of any kind: use a comma or a full stop.
- Calm and direct. No praise for its own sake, no hype, no guilt.
- Never mention his body weight, his weight goals, any health condition or medication: these lines are read out by a speech service.
- Use only numbers from the plan and his record. Never invent a load or a rep count.

Return one entry per exercise, in the plan's order, with its name exactly as the plan writes it.`;

const Lines = z.object({ exercises: z.array(z.object({ name: z.string(), line: z.string() })) });

const describe = (p: PlanExercise) => {
  const sets = p.sets.map((s, i) => `set ${i + 1}: ${p.bodyweight || s.load == null ? "" : `${s.load} kg x `}${s.reps ?? "?"}`).join("; ");
  return `- ${p.name}: ${p.sets.length} sets of ${p.reps}${p.bodyweight ? ", bodyweight" : ""}. Today's numbers on his screen: ${sets}.${p.last ? ` Last session: ${p.last}.` : " No earlier session."}${p.levelUp ? " The programme says level up today: this is a new working load." : ""}`;
};

/** The numbers a line may say for one exercise: its set count, the loads and reps on his screen, the
 *  prescription's own numbers, and those in its last session. Anything else is a number Claude made up. */
function allowedNumbers(p: PlanExercise): Set<number> {
  const ok = new Set<number>([p.sets.length]);
  for (const s of p.sets) {
    if (s.load != null) ok.add(s.load);
    if (s.reps != null) ok.add(s.reps);
  }
  for (const m of `${p.reps} ${p.last ?? ""}`.matchAll(/\d+(?:\.\d+)?/g)) ok.add(Number(m[0]));
  return ok;
}

/** A line is spoken only if it keeps to the rules above. Its numbers must be the plan's own (or a few
 *  seconds of tempo, "3 seconds down"); one that breaks a rule is dropped, and the plain line is said. */
function clean(line: string, p: PlanExercise): { line: string } | { dropped: string } {
  const t = line.replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 260 || t.split(" ").length > 45) return { dropped: "length" };
  const symbol = t.match(/[()\/;%&+=<>#*_]/);
  if (symbol) return { dropped: `symbol ${symbol[0]}` };
  if (/asthma|inhaler|medic|body ?weight|weigh-?in|\bweigh\b|goal weight/i.test(t)) return { dropped: "private" };
  const ok = allowedNumbers(p);
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(\s+seconds?\b)?/gi)) {
    const n = Number(m[1]);
    if (m[2] ? n > 10 : !ok.has(n)) return { dropped: `number ${m[0].trim()}` };
  }
  return { line: t };
}

/** `dropped` names each exercise whose line broke a rule, and the rule: the phone says the plain line there. */
export type ScriptResult = { lines: Record<string, string>; dropped: Record<string, string>; cost: number } | { lines: null; reason: string };

export async function writeScript(tz: string, plan: PlanExercise[]): Promise<ScriptResult> {
  let prepared: { system: { type: "text"; text: string }[]; user: string; usageId: string; reserve: number };
  try {
    prepared = await transaction(async () => {
      const state = await admit(tz);
      const record = await buildRecord(tz);
      const system = [
        { type: "text" as const, text: INSTRUCTIONS },
        { type: "text" as const, text: `# His record\n\n${record.text}` },
      ];
      const user = `TODAY'S PLAN\n${plan.map(describe).join("\n")}`;
      const requestBytes = Buffer.byteLength(JSON.stringify(system)) + Buffer.byteLength(user);
      const held = await reserve(state, { model: MODEL, requestBytes, maxTokens: MAX_TOKENS, fallbacks: [], what: "session" });
      return { system, user, ...held };
    });
  } catch (e) {
    if (e instanceof CoachError) return { lines: null, reason: e.message };
    throw e;
  }

  try {
    const msg = await anthropic().messages.parse(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        output_config: { effort: "low", format: zodOutputFormat(Lines) },
        system: prepared.system,
        messages: [{ role: "user", content: prepared.user }],
      },
      { signal: AbortSignal.timeout(DEADLINE_MS) },
    );
    const cost = callCostMicros(MODEL, msg);
    const refused = msg.stop_reason === "refusal";
    await settle(prepared.usageId, { model: msg.model, usage: msg.usage, cost, ok: !refused, error: refused ? "refusal" : null, note: "voice session lines" });
    if (refused || !msg.parsed_output) return { lines: null, reason: "The coach wrote no lines this time; the set calls carry the session." };
    const byName = new Map(plan.map((p) => [p.name, p]));
    const lines: Record<string, string> = {};
    const dropped: Record<string, string> = {};
    for (const e of msg.parsed_output.exercises) {
      const p = byName.get(e.name);
      if (!p) continue;
      const c = clean(e.line, p);
      if ("line" in c) lines[e.name] = c.line;
      else dropped[e.name] = c.dropped;
    }
    for (const p of plan) if (!(p.name in lines) && !(p.name in dropped)) dropped[p.name] = "missing";
    if (Object.keys(dropped).length) console.log("[siege] voice: lines dropped", JSON.stringify(dropped));
    return { lines, dropped, cost };
  } catch (e) {
    const charge = failureCharge(e, prepared.reserve);
    await settle(prepared.usageId, { model: MODEL, cost: charge.cost, ok: false, error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : "error", note: charge.note }).catch(() => {});
    console.error("[siege] voice: session lines failed", e instanceof Error ? e.message : e);
    return { lines: null, reason: "The coach could not write today's lines; the set calls carry the session." };
  }
}
