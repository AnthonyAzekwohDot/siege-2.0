// The coach's assessment of a training day: every set he logged, judged against that day's plan, his
// previous session of each lift, and how hard each set felt. The app works out every number
// (src/lib/session-facts.ts); Claude writes the judgement, and any sentence that quotes a number the facts
// do not hold is dropped. One review per day, keyed on the sets it read: asking again with the same sets
// returns it unpaid, and a day is reviewed at most four times. Paid from the coach's monthly budget.
import { randomUUID } from "node:crypto";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { query, transaction } from "@/server/db";
import * as Q from "@/server/queries";
import { addDays } from "@/server/zone";
import { factsText, liftText, type SessionFacts } from "@/lib/session-facts";
import { defaultProteinFloor, totalProtein } from "@/lib/sprint";
import type { DailyLog, Meal } from "@/lib/types";
import { allowedFrom, spokenCheck, writtenCheck } from "@/server/voice/spoken";
import { admit, CoachError, failureCharge, reserve, settle } from "./budget";
import { callCostMicros } from "./cost";
import { anthropic, MODEL } from "./turn";
import { basisFor, dayLog, longDay, pendingFor, readReview, type ReviewView, type Row, type SessionReview } from "./workout";

export { readReview, REVIEW_DAYS, type ReviewView, type SessionReview } from "./workout";

const n = (x: number) => Math.round(x).toLocaleString("en-GB");
const MAX_TOKENS = 4_000; // thinking included; the review is short
const DEADLINE_MS = 60_000;
export const MAX_PER_DAY = 4;

const INSTRUCTIONS = `You are the coach inside Siege, Anthony's own training app, assessing one workout he logged. He runs a 4-day Upper/Lower programme, at home with dumbbells or at a gym with a barbell, cables and machines (THE SESSION says when it was the gym; otherwise it was home), with double progression: he stays at a load and adds reps until every prescribed set reaches the top of the range, then adds load and drops to the bottom of the range. THE SESSION below is the app's account of that day: every set he logged, how hard each felt when he tapped it, the time between ticks, and how each lift compares with its previous session and with the plan. It is your only source of facts. CONTEXT adds his food that day and what the coach asked for last time.

Judge it as a strength coach who watched every set:
- Effort. Easy means 3 or more reps left, hard 1 to 2 left, all out none left. Working sets should mostly end hard. Easy on every set of a lift means the load is light for the range. All out on early sets, or reps falling by more than 2 across the sets, means the load is heavy or the rest too short. Where effort was not tapped, say it was not logged; never guess it.
- Progress. More reps or more load than the previous session at a similar effort is progress. Matching it in a deload week, or while eating in a deficit, is a good result; say so when it applies. A first session of a lift is a baseline.
- Time between ticks includes the set itself: about 2 minutes means the planned 90 seconds of rest. Mention it only when it explains a result.
- Food: mention it only if it is low enough to explain a flat session, and as fuel, never as a rule broken.
- Missed sets or lifts: state them and give the next action. No comment on gaps between sessions.
- Next time: each lift carries the app's next step. Follow it. You may add how to get there (effort, rest, form), never a different load or rep target.

Write:
- verdict: one or two sentences, the overall call on the session and the one fact that shows it best.
- lifts: one entry per lift in THE SESSION, in its order, name exactly as written there: one sentence, your call on that lift.
- nextTime: one to three short actions for his next session, the most important first.
- spoken: what the voice coach says aloud at the end of the session: two or three short sentences, under 50 words in all, the verdict and the first action. Written for the ear: no symbols, no brackets, no abbreviations ("kilos", not "kg"), a decimal as digits ("17.5 kilos"). Never mention his body weight, food, health or medication: it is read out by a speech service.

For every field: use only numbers that appear in THE SESSION or CONTEXT, and in a lift's sentence only that lift's own numbers. Write each as digits ("1 set", "3 sets", never "one set" or "three sets"). No percentages and no clock times: "95 seconds", not "1:35". British English. Never use a dash of any kind: use a comma or a full stop. Calm and direct, plain sentences, no headings or lists inside a field. No praise for its own sake, no hype, no guilt, no streak talk. You are not a doctor: if the log suggests pain or injury, say to stop and get it checked, nothing more.`;

const Out = z.object({
  verdict: z.string(),
  lifts: z.array(z.object({ name: z.string(), call: z.string() })),
  nextTime: z.array(z.string()),
  spoken: z.string(),
});

/** Fuel and what the coach asked for last time. No body weight: the review is about the training. */
async function contextFor(log: DailyLog, date: string): Promise<string> {
  const [profile, dayBefore, last] = await Promise.all([
    Q.getUserProfile(),
    query<{ meals: Meal[] | null }>("select meals from daily_logs where date = $1", [addDays(date, -1)]),
    query<{ day: string; review: SessionReview }>("select day, review from session_review where day < $1 and day >= $2 and review is not null order by day desc limit 1", [date, addDays(date, -60)]),
  ]);
  const floor = profile.protein_floor_g ?? defaultProteinFloor(profile.goal_weight_kg ?? null, profile.weight_kg);
  const lines = [`He eats to a deficit target of ${n(profile.deficit_target)} kcal a day; his protein floor is ${n(floor)} g a day.`];
  const before = dayBefore.rows[0]?.meals ?? [];
  lines.push(before.length ? `The day before: ${n(before.reduce((s, m) => s + m.calories, 0))} kcal and ${totalProtein(before)} g protein logged.` : "The day before: no food logged.");
  const ticks = Object.values(log.exercise_logs ?? {}).flat().map((s) => (s?.done && s.doneAt ? Date.parse(s.doneAt) : NaN)).filter((t) => !Number.isNaN(t));
  const meals = log.meals ?? [];
  if (ticks.length) {
    const lastTick = Math.max(...ticks);
    const eaten = meals.filter((m) => Date.parse(m.loggedAt) <= lastTick);
    lines.push(eaten.length ? `That day, before his last set: ${n(eaten.reduce((s, m) => s + m.calories, 0))} kcal and ${totalProtein(eaten)} g protein logged.` : "That day: no food logged before his last set.");
  } else {
    lines.push(meals.length ? `That day: ${n(meals.reduce((s, m) => s + m.calories, 0))} kcal and ${totalProtein(meals)} g protein logged in all.` : "That day: no food logged.");
  }
  const prior = last.rows[0];
  if (prior?.review?.nextTime?.length) lines.push(`The coach's last review, of ${longDay(prior.day)}, asked for this next time: ${prior.review.nextTime.join(" ")}`);
  return lines.join("\n");
}

/** Each part is kept only if it keeps to the rules; the app's own words stand where one is dropped. A
 *  sentence about one lift may use only that lift's numbers (and the effort scale's 1 to 3), so a load
 *  borrowed from another lift is caught; the verdict, next time and the spoken close may use the session's. */
function checked(out: z.infer<typeof Out>, facts: SessionFacts, allowed: Set<number>): SessionReview {
  const dropped: string[] = [];
  const v = writtenCheck(out.verdict, allowed, 400);
  let verdict: string;
  if ("line" in v) verdict = v.line;
  else {
    dropped.push(`verdict: ${v.dropped}`);
    verdict = `${facts.setsDone} of ${facts.setsPlanned} planned sets done.`;
  }
  const byName = new Map(out.lifts.map((l) => [l.name, l.call]));
  const lifts: SessionReview["lifts"] = [];
  for (const l of facts.lifts) {
    const call = byName.get(l.name);
    if (call == null) continue;
    const own = new Set([1, 2, 3, ...allowedFrom(liftText(l))]);
    const c = writtenCheck(call, own, 320);
    if ("line" in c) lifts.push({ name: l.name, call: c.line });
    else dropped.push(`${l.name}: ${c.dropped}`);
  }
  for (const name of byName.keys()) if (!facts.lifts.some((l) => l.name === name)) dropped.push(`${name}: not in the session`);
  const nextTime: string[] = [];
  for (const [i, a] of out.nextTime.slice(0, 3).entries()) {
    const c = writtenCheck(a, allowed, 240);
    if ("line" in c) nextTime.push(c.line);
    else dropped.push(`next ${i + 1}: ${c.dropped}`);
  }
  // 320 characters: the most /api/voice/say will speak.
  const s = spokenCheck(out.spoken, allowed, { chars: 320, words: 60 }, true, true);
  if (!("line" in s)) dropped.push(`spoken: ${s.dropped}`);
  return { verdict, lifts, nextTime, spoken: "line" in s ? s.line : null, dropped, setsDone: facts.setsDone, writtenAt: new Date().toISOString() };
}

/** Reviews the day, or returns the review already written for the same facts. One attempt at a time per
 *  day: a second request while one is being written is told so, and only the attempt that holds the day's
 *  token may store its review or clear the mark, so a slow attempt never overwrites a newer one. */
export async function writeReview(tz: string, date: string): Promise<ReviewView> {
  type Go = { system: { type: "text"; text: string }[]; user: string; facts: SessionFacts; basis: string; allowed: Set<number>; usageId: string; reserve: number; token: string };
  let prepared: { done: ReviewView } | { go: Go };
  try {
    prepared = await transaction(async () => {
      const log = await dayLog(date);
      const keyed = await basisFor(log, date);
      if (!log || !keyed) return { done: { review: null, stale: false, pending: false, reason: "No set was ticked done that day, so there is nothing to review.", nothing: true } };
      const { facts, basis } = keyed;
      const row = (await query<Row>("select basis, review, generations, pending_until, pending_basis, pending_token from session_review where day = $1 for update", [date])).rows[0];
      const view = (o: Partial<ReviewView>): { done: ReviewView } => ({ done: { review: row?.review ?? null, stale: Boolean(row?.review && row.basis !== basis), pending: false, reason: null, nothing: false, ...o } });
      if (row?.review && row.basis === basis) return view({});
      if (pendingFor(row)) return view({ pending: true });
      if ((row?.generations ?? 0) >= MAX_PER_DAY) return view({ reason: `This day has been reviewed ${MAX_PER_DAY} times, the most for one day. Ask in Coach for more.` });
      const state = await admit(tz);
      const context = await contextFor(log, date);
      const system = [{ type: "text" as const, text: INSTRUCTIONS }];
      const user = `THE SESSION\n${factsText(facts)}\n\nCONTEXT\n${context}`;
      const requestBytes = Buffer.byteLength(JSON.stringify(system)) + Buffer.byteLength(user);
      const held = await reserve(state, { model: MODEL, requestBytes, maxTokens: MAX_TOKENS, fallbacks: [], what: "review" });
      const token = randomUUID();
      await query(
        `insert into session_review (day, generations, pending_until, pending_basis, pending_token) values ($1, 1, now() + interval '2 minutes', $2, $3)
         on conflict (day) do update set generations = session_review.generations + 1, pending_until = excluded.pending_until,
           pending_basis = excluded.pending_basis, pending_token = excluded.pending_token, updated_at = now()`,
        [date, basis, token],
      );
      return { go: { system, user, facts, basis, allowed: allowedFrom(user), ...held, token } };
    });
  } catch (e) {
    if (e instanceof CoachError) return { ...(await readReview(date)), reason: e.message };
    throw e;
  }
  if ("done" in prepared) return prepared.done;
  const go = prepared.go;
  const mine = "day = $1 and pending_token = $2";
  /** Clears this attempt's mark; one the API turned away unrun costs no attempt of the day's four either. */
  const release = (unpaid: boolean) =>
    query(`update session_review set pending_until = null, pending_basis = null, pending_token = null, generations = greatest(generations - ${unpaid ? 1 : 0}, 0), updated_at = now() where ${mine}`, [date, go.token]).catch(() => {});

  let settled = false;
  try {
    const msg = await anthropic().messages.parse(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        output_config: { effort: "low", format: zodOutputFormat(Out) },
        system: go.system,
        messages: [{ role: "user", content: go.user }],
      },
      { signal: AbortSignal.timeout(DEADLINE_MS) },
    );
    const cost = callCostMicros(MODEL, msg);
    const refused = msg.stop_reason === "refusal" || !msg.parsed_output;
    await settle(go.usageId, { model: msg.model, usage: msg.usage, cost, ok: !refused, error: refused ? (msg.stop_reason === "refusal" ? "refusal" : `no review (${msg.stop_reason})`) : null, note: "session review" });
    settled = true; // from here on, the call's real cost stands whatever else fails
    await query("update session_review set cost_micros = cost_micros + $2 where day = $1", [date, cost]);
    if (refused) {
      await release(false);
      return { ...(await readReview(date)), reason: "The coach wrote no review this time. Try again later." };
    }
    const review = checked(msg.parsed_output!, go.facts, go.allowed);
    if (review.dropped.length) console.log("[siege] review: parts dropped", JSON.stringify(review.dropped));
    const stored = await query(
      `update session_review set review = $3, basis = $4, pending_until = null, pending_basis = null, pending_token = null, written_at = now(), updated_at = now() where ${mine}`,
      [date, go.token, JSON.stringify(review), go.basis],
    );
    // Its mark ran out and a newer attempt took the day: that one's review stands, not this one.
    if (!stored.rowCount) return readReview(date);
    return { ...(await readReview(date)), review };
  } catch (e) {
    const charge = failureCharge(e, go.reserve);
    if (!settled) await settle(go.usageId, { model: MODEL, cost: charge.cost, ok: false, error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : "error", note: charge.note }).catch(() => {});
    await release(!settled && charge.cost === 0);
    console.error("[siege] review failed", e instanceof Error ? e.message : e);
    return { ...(await readReview(date)), reason: "The coach could not review the session. Try again in a minute." };
  }
}
