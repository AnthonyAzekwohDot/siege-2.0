// A training day as the app reads it, for the coach: the day's facts (src/lib/session-facts.ts) and its
// stored review. Shared by the review (src/server/coach/review.ts) and the coach's record, kept apart from
// the Claude calls so the record can read it without importing them.
import { createHash } from "node:crypto";
import { format, parseISO } from "date-fns";
import { query } from "@/server/db";
import * as Q from "@/server/queries";
import { addDays } from "@/server/zone";
import { getTrainingPhase, planFor, resolvePlace } from "@/lib/constants";
import { byExerciseFromLogs } from "@/lib/overload";
import { anyDone, factsText, sessionFacts, type SessionFacts } from "@/lib/session-facts";
import type { DailyLog, SetEntry } from "@/lib/types";

/** How far back a day can be reviewed, and how far back its lifts' history is read. */
export const REVIEW_DAYS = 400;

export interface SessionReview {
  verdict: string;
  lifts: { name: string; call: string }[];
  nextTime: string[];
  /** Said by the voice coach as the session closes; null when it broke a rule. */
  spoken: string | null;
  /** The parts dropped, and the rule each broke: "Goblet Squat: number 14". */
  dropped: string[];
  setsDone: number;
  writtenAt: string;
}

export interface ReviewView {
  review: SessionReview | null;
  /** The sets have changed since the review was written. */
  stale: boolean;
  /** A review of these same sets is being written now. */
  pending: boolean;
  reason: string | null;
  /** No set was ticked done that day. */
  nothing: boolean;
}

export interface Row {
  basis: string | null;
  review: SessionReview | null;
  generations: number;
  pending_until: string | null;
  pending_basis: string | null;
  pending_token: string | null;
}

export const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
export const longDay = (ymd: string) => format(parseISO(ymd), "EEEE d MMMM");

export async function dayLog(date: string): Promise<DailyLog | null> {
  return (await query<DailyLog>("select * from daily_logs where date = $1", [date])).rows[0] ?? null;
}

/** A review of this day is being written now (one at a time per day, whatever its sets). */
export const pendingFor = (row: Row | undefined) => Boolean(row?.pending_until && Date.parse(row.pending_until) > Date.now());

/** The day's sets as the app reads them, and every lift's history up to it. */
export async function factsFor(log: DailyLog, date: string): Promise<SessionFacts> {
  const weekday = format(parseISO(date), "EEEE").toLowerCase();
  const [profile, rows] = await Promise.all([
    Q.getUserProfile(),
    query<{ date: string; exercise_logs: Record<string, SetEntry[]> | null }>("select date, exercise_logs from daily_logs where date >= $1 and date <= $2 order by date desc", [addDays(date, -REVIEW_DAYS), date]),
  ]);
  const histories = byExerciseFromLogs(rows.rows.map((r) => ({ date: r.date, exercise_logs: r.exercise_logs ?? undefined })));
  // The plan of the place that day was trained in (its own, stamped with its first set; before that, the place last chosen).
  const place = resolvePlace(log.place, profile.training_place);
  const schedule = planFor(place, weekday);
  return sessionFacts({ date, schedule, place, logs: log.exercise_logs ?? {}, histories, phaseOn: (d) => getTrainingPhase(profile.sprint_start_date, d) });
}

/** What a review is keyed on: every fact it judged except the times between ticks (the previous sessions,
 *  the plan and phase, each set's load, reps and effort). A set un-ticked and ticked again is the same
 *  review, never paid for twice; an edit to last week's log makes this week's review stale. */
export async function basisFor(log: DailyLog | null, date: string): Promise<{ facts: SessionFacts; basis: string } | null> {
  if (!log || !anyDone(log.exercise_logs ?? {})) return null;
  const facts = await factsFor(log, date);
  return { facts, basis: hash(factsText(facts, { timing: false })) };
}

/** The stored review of a day, and whether the sets have changed since. */
export async function readReview(date: string): Promise<ReviewView> {
  const [log, rows] = await Promise.all([dayLog(date), query<Row>("select basis, review, generations, pending_until, pending_basis, pending_token from session_review where day = $1", [date])]);
  const keyed = await basisFor(log, date);
  const row = rows.rows[0];
  return { review: row?.review ?? null, stale: Boolean(row?.review && row.basis !== keyed?.basis), pending: Boolean(keyed) && pendingFor(row), reason: null, nothing: !keyed };
}

/** For the coach's record: the most recent training day up to `today`, as the app reads it, and its review. */
export async function lastWorkoutText(today: string, days = 120): Promise<string | null> {
  const found = await query<DailyLog>(
    `select * from daily_logs where date <= $1 and date >= $2 and exists (
       select 1 from jsonb_each(coalesce(exercise_logs, '{}'::jsonb)) e, jsonb_array_elements(case when jsonb_typeof(e.value) = 'array' then e.value else '[]'::jsonb end) s
       where jsonb_typeof(s) = 'object' and (s->>'done')::boolean)
     order by date desc limit 1`,
    [today, addDays(today, -days)],
  );
  const log = found.rows[0];
  if (!log) return null;
  const [facts, view] = await Promise.all([factsFor(log, log.date), readReview(log.date)]);
  const lines = [factsText(facts)];
  if (view.review) {
    lines.push("", `The coach's review of it${view.stale ? " (written before some of these sets changed)" : ""}: ${view.review.verdict}`);
    for (const l of view.review.lifts) lines.push(`- ${l.name}: ${l.call}`);
    if (view.review.nextTime.length) lines.push(`Next time: ${view.review.nextTime.join(" ")}`);
  }
  return lines.join("\n");
}
