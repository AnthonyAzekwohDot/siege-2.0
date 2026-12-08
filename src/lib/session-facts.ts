// One training day, worked out from the sets he logged: what was planned, what he did, how hard it felt,
// the time between ticks, and how each lift compares with its previous session. Code does every count and
// comparison here. The coach's review only judges them, and may quote no number this text does not hold.
import { format, parseISO } from "date-fns";
import type { DayOfWeek, DaySchedule, Exercise, PhaseInfo, Place, SetEntry } from "@/lib/types";
import type { ExerciseSession } from "@/lib/queries";
import { est1RM, getProgressionTarget } from "@/lib/overload";
import { effortOf, effortWords, type EffortKey } from "@/lib/effort";
import { dayHasLift } from "@/lib/constants";

export interface SetFact {
  n: number; // 1-based
  load: number | null; // null: bodyweight
  reps: number | null;
  done: boolean;
  effort: EffortKey | null;
  /** Seconds from the tick before it in this lift: the set itself plus the rest before it. */
  gapS: number | null;
}

export interface LiftFacts {
  name: string;
  bodyweight: boolean;
  inPlan: boolean;
  /** Sets prescribed that day (deload-adjusted). For a lift outside the day's programme, the sets logged. */
  sets: number;
  repsPlan: string;
  range: [number, number] | null;
  /** The load and the call the card showed for that day, before it began. */
  plannedLoad: number | null;
  plan: string | null;
  logged: SetFact[];
  done: number;
  missed: number;
  /** The load most done sets shared (ties go to the heavier); null for bodyweight. */
  load: number | null;
  repsDone: number[];
  totalReps: number;
  /** Kilograms moved: load times reps over the done loaded sets. */
  volume: number;
  /** Every prescribed set done at the working load, each at the top of the range or above. */
  topOfRange: boolean;
  belowRange: number;
  /** The first done set's reps minus the last's, when they share the load; positive when reps fell. */
  dropOff: number | null;
  effort: Record<EffortKey | "none", number>;
  pr: boolean;
  previous: { date: string; sets: SetFact[]; totalReps: number; volume: number; load: number | null } | null;
  /** Against the previous session; `perSet` compares the same set numbers, done in both. */
  change: { reps: number; volume: number; load: number | null; perSet: { n: number; diff: number }[] } | null;
  /** The app's own next step for this lift, taking this session as the last one. */
  next: string | null;
}

export interface SessionFacts {
  date: string;
  /** Where he trained: the plan the day is judged against. */
  place: Place;
  focus: string;
  phase: PhaseInfo;
  lifts: LiftFacts[];
  /** Done sets of the day's programme; work outside it is counted apart, in offPlanSets. */
  setsDone: number;
  setsPlanned: number;
  offPlanSets: number;
  liftsPlanned: number;
  liftsStarted: number;
  liftsComplete: number;
  /** First tick to last, when two or more ticks carry their time. */
  minutes: number | null;
  medianGapS: number | null;
  rated: number;
}

const isDone = (s: SetEntry | null | undefined): s is SetEntry => Boolean(s?.done);

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const WEEKDAYS: DayOfWeek[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const weekdayOf = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};

/** The next day after `date` whose programme has this lift (at home or at the gym: where he will train
 *  that day is not known yet), within two weeks; null if none does. */
function nextSessionOf(name: string, date: string): string | null {
  for (let k = 1; k <= 14; k++) {
    const d = addDays(date, k);
    if (dayHasLift(weekdayOf(d), name)) return d;
  }
  return null;
}

function workingLoad(sets: SetEntry[]): number | null {
  const counts = new Map<number, number>();
  for (const s of sets) if (s.load != null) counts.set(s.load, (counts.get(s.load) ?? 0) + 1);
  let best: number | null = null;
  let n = -1;
  for (const [load, c] of counts) if (c > n || (c === n && load > (best ?? -1))) [best, n] = [load, c];
  return best;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
};

/** The logged sets of one lift, in set order, with the time between ticks. */
function setFacts(sets: (SetEntry | null | undefined)[], bodyweight: boolean): SetFact[] {
  const logged = sets
    .map((s, i) => (s ? { s, n: s.set ?? i + 1 } : null))
    .filter((x): x is { s: SetEntry; n: number } => x != null && (x.s.done || x.s.reps != null));
  // Gaps by the order the ticks happened, which is usually the set order but need not be.
  const timed = logged.filter((x) => x.s.done && x.s.doneAt && !Number.isNaN(Date.parse(x.s.doneAt))).sort((a, b) => Date.parse(a.s.doneAt!) - Date.parse(b.s.doneAt!));
  const gap = new Map<number, number>();
  for (let i = 1; i < timed.length; i++) gap.set(timed[i].n, Math.round((Date.parse(timed[i].s.doneAt!) - Date.parse(timed[i - 1].s.doneAt!)) / 1000));
  return logged.map(({ s, n }) => ({
    n,
    load: bodyweight ? null : s.load,
    reps: s.reps,
    done: s.done,
    effort: s.done ? effortOf(s.rpe) : null,
    gapS: gap.get(n) ?? null,
  }));
}

function liftFacts(
  exercise: Exercise,
  inPlan: boolean,
  date: string,
  sets: (SetEntry | null | undefined)[],
  history: ExerciseSession[],
  phase: PhaseInfo,
  phaseOn: (date: string) => PhaseInfo,
): LiftFacts {
  const bodyweight = Boolean(exercise.isBodyweight);
  const before = history.filter((h) => h.date < date); // newest first, as stored
  const doneSets = sets.filter(isDone);
  const prescribed = inPlan ? Math.max(1, Math.round(exercise.sets * phase.setMultiplier)) : doneSets.length;
  const range = exercise.repRange ?? null;
  const planned = inPlan ? getProgressionTarget(exercise, before, date, prescribed, phase.isDeload) : null;
  const logged = setFacts(sets, bodyweight);
  const doneFacts = logged.filter((s) => s.done);
  const load = bodyweight ? null : workingLoad(doneSets);
  const repsDone = doneFacts.map((s) => s.reps ?? 0);
  const totalReps = repsDone.reduce((a, b) => a + b, 0);
  const volume = bodyweight ? 0 : Math.round(doneSets.reduce((a, s) => a + (s.load ?? 0) * (s.reps ?? 0), 0));
  const atLoad = doneFacts.filter((s) => bodyweight || s.load === load);
  const topOfRange = range != null && atLoad.length >= prescribed && atLoad.every((s) => (s.reps ?? 0) >= range[1]);
  const belowRange = range ? doneFacts.filter((s) => (s.reps ?? 0) < range[0]).length : 0;
  const first = doneFacts[0];
  const last = doneFacts[doneFacts.length - 1];
  const dropOff = doneFacts.length >= 2 && first.load === last.load ? (first.reps ?? 0) - (last.reps ?? 0) : null;
  const effort = { easy: 0, hard: 0, max: 0, none: 0 };
  for (const s of doneFacts) effort[s.effort ?? "none"]++;

  // A record beats every set done before that day (the card's own rule), by estimated one-rep max, or reps when bodyweight.
  const score = (s: { load: number | null; reps: number | null }) => (bodyweight ? s.reps ?? 0 : est1RM(s.load, s.reps));
  let best = 0;
  for (const h of before) for (const s of h.sets) if (s?.done) best = Math.max(best, score(s));
  const pr = best > 0 && doneSets.some((s) => score(s) > best);

  const prevSession = before.find((h) => h.sets.some(isDone));
  let previous: LiftFacts["previous"] = null;
  let change: LiftFacts["change"] = null;
  if (prevSession) {
    const prevDone = prevSession.sets.filter(isDone);
    const pf = setFacts(prevSession.sets, bodyweight).filter((s) => s.done);
    const pReps = pf.reduce((a, s) => a + (s.reps ?? 0), 0);
    const pVolume = bodyweight ? 0 : Math.round(prevDone.reduce((a, s) => a + (s.load ?? 0) * (s.reps ?? 0), 0));
    const pLoad = bodyweight ? null : workingLoad(prevDone);
    previous = { date: prevSession.date, sets: pf, totalReps: pReps, volume: pVolume, load: pLoad };
    if (doneFacts.length) {
      change = {
        reps: totalReps - pReps,
        volume: volume - pVolume,
        load: bodyweight || load == null || pLoad == null ? null : Math.round((load - pLoad) * 10) / 10,
        perSet: doneFacts.flatMap((s) => {
          const p = pf.find((x) => x.n === s.n);
          return p ? [{ n: s.n, diff: (s.reps ?? 0) - (p.reps ?? 0) }] : [];
        }),
      };
    }
  }

  // The next step as the card will show it at the lift's next session: that day's phase (a deload adds no load) and sets.
  let next: string | null = null;
  if (inPlan && doneSets.length) {
    const when = nextSessionOf(exercise.name, date) ?? addDays(date, 1);
    const then = phaseOn(when);
    const thenSets = Math.max(1, Math.round(exercise.sets * then.setMultiplier));
    next = getProgressionTarget(exercise, [{ date, sets: sets.filter((s): s is SetEntry => s != null) }, ...before], when, thenSets, then.isDeload).suggestion;
  }

  return {
    name: exercise.name,
    bodyweight,
    inPlan,
    sets: prescribed,
    repsPlan: exercise.reps,
    range,
    plannedLoad: planned?.workingLoad ?? null,
    plan: planned?.suggestion ?? null,
    logged,
    done: doneFacts.length,
    missed: Math.max(0, prescribed - doneFacts.length),
    load,
    repsDone,
    totalReps,
    volume,
    topOfRange,
    belowRange,
    dropOff,
    effort,
    pr,
    previous,
    change,
    next,
  };
}

/** The day's facts. `histories` holds each lift's sessions, newest first (the day itself may be among them). */
export function sessionFacts(input: {
  date: string;
  schedule: DaySchedule | undefined;
  /** The place `schedule` is the plan of. Left out: home. */
  place?: Place;
  logs: Record<string, (SetEntry | null)[]>;
  histories: Record<string, ExerciseSession[]>;
  /** The training phase on any day (sets halved and no load added in a deload). */
  phaseOn: (date: string) => PhaseInfo;
}): SessionFacts {
  const { date, schedule, logs, histories, phaseOn } = input;
  const phase = phaseOn(date);
  const planned = schedule?.exercises ?? [];
  const lifts = planned.map((e) => liftFacts(e, true, date, logs[e.name] ?? [], histories[e.name] ?? [], phase, phaseOn));
  // A lift logged that day but not in its programme (a swapped day, an older programme): reported, never judged against a plan.
  for (const [name, sets] of Object.entries(logs)) {
    if (planned.some((e) => e.name === name) || !(sets ?? []).some(isDone)) continue;
    const bodyweight = (sets ?? []).every((s) => !s || s.load == null);
    lifts.push(liftFacts({ name, sets: 0, reps: "", completed: false, isBodyweight: bodyweight }, false, date, sets ?? [], histories[name] ?? [], phase, phaseOn));
  }
  const ticks = Object.values(logs)
    .flat()
    .filter((s): s is SetEntry => isDone(s) && Boolean(s.doneAt) && !Number.isNaN(Date.parse(s.doneAt!)))
    .map((s) => Date.parse(s.doneAt!));
  const gaps = lifts.flatMap((l) => l.logged.map((s) => s.gapS).filter((g): g is number => g != null));
  const inPlan = lifts.filter((l) => l.inPlan);
  return {
    date,
    place: input.place ?? "home",
    focus: schedule?.focus ?? "Training",
    phase,
    lifts,
    setsDone: inPlan.reduce((a, l) => a + l.done, 0),
    setsPlanned: inPlan.reduce((a, l) => a + l.sets, 0),
    offPlanSets: lifts.filter((l) => !l.inPlan).reduce((a, l) => a + l.done, 0),
    liftsPlanned: inPlan.length,
    liftsStarted: inPlan.filter((l) => l.done > 0).length,
    liftsComplete: inPlan.filter((l) => l.done >= l.sets).length,
    minutes: ticks.length >= 2 ? Math.round((Math.max(...ticks) - Math.min(...ticks)) / 60_000) : null,
    medianGapS: median(gaps),
    rated: lifts.reduce((a, l) => a + l.done - l.effort.none, 0),
  };
}

/** Whether any set was ticked done that day. */
export const anyDone = (logs: Record<string, (SetEntry | null)[]>) => Object.values(logs).some((sets) => (sets ?? []).some(isDone));

// ── As text, for the coach ──

const day = (ymd: string) => format(parseISO(ymd), "EEEE d MMMM");
const kg = (x: number) => `${Math.round(x * 10) / 10} kg`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `timing: false` leaves out every time between ticks: the review's key, so a set un-ticked and ticked
 *  again (same numbers, a new time) is the same review, never paid for twice. */
type TextOptions = { timing: boolean };

function setText(s: SetFact, withGap: boolean): string {
  const what = s.load != null ? `${kg(s.load)} x ${s.reps ?? 0}` : `${plural(s.reps ?? 0, "rep")}`;
  const parts = [`set ${s.n}: ${what}`];
  if (!s.done) parts.push("not ticked done");
  else parts.push(s.effort ? effortWords(s.effort) : "effort not tapped");
  if (withGap && s.gapS != null) parts.push(`${s.gapS} seconds after the tick before`);
  return parts.join(", ");
}

const more = (n: number, unit: string, fewer = "fewer") => (n === 0 ? `the same ${unit}` : `${Math.abs(n)} ${n > 0 ? "more" : fewer} ${unit}`);

/** One lift's block of the facts. Its numbers are the only ones a sentence about that lift may use. */
export function liftText(l: LiftFacts, opts: TextOptions = { timing: true }): string {
  const lines: string[] = [];
  const head = l.inPlan
    ? `${l.name}: planned ${l.sets} sets of ${l.repsPlan}${l.bodyweight ? ", bodyweight" : l.plannedLoad != null ? ` at ${kg(l.plannedLoad)}` : ""}.${l.plan ? ` The app's call for the day: "${l.plan}"` : ""}`
    : `${l.name}: not in that day's programme; logged anyway.`;
  lines.push(head);
  if (!l.done) {
    lines.push(l.logged.length ? `  Started but no set ticked done: ${l.logged.map((s) => setText(s, false)).join("; ")}.` : "  Not done.");
    return lines.join("\n");
  }
  lines.push(`  Logged: ${l.logged.map((s) => setText(s, opts.timing)).join("; ")}.`);
  const sum = [`${l.done} of ${l.sets} sets done`];
  if (l.missed) sum.push(`${plural(l.missed, "set")} short`);
  sum.push(`${l.totalReps} reps in all`);
  if (!l.bodyweight) sum.push(`${l.volume} kg moved`);
  lines.push(`  ${sum.join(", ")}.`);
  if (l.dropOff != null) lines.push(`  ${l.dropOff > 0 ? `Reps fell by ${l.dropOff} from the first done set to the last` : l.dropOff < 0 ? `Reps rose by ${-l.dropOff} from the first done set to the last` : "The first and last done sets matched"}.`);
  if (l.range) {
    if (l.topOfRange) lines.push(`  Every prescribed set reached ${l.range[1]}, the top of the range.`);
    else if (l.belowRange) lines.push(`  ${plural(l.belowRange, "set")} below ${l.range[0]}, the bottom of the range.`);
  }
  const e = l.effort;
  lines.push(`  Effort: ${[e.easy && `${e.easy} easy`, e.hard && `${e.hard} hard`, e.max && `${e.max} all out`, e.none && `${e.none} not tapped`].filter(Boolean).join(", ")}.`);
  if (l.previous) {
    lines.push(`  Previous session, ${day(l.previous.date)}: ${l.previous.sets.map((s) => setText(s, false)).join("; ")}. ${l.previous.totalReps} reps${l.bodyweight ? "" : `, ${l.previous.volume} kg moved`}.`);
    if (l.change) {
      const c = l.change;
      const vs = [more(c.reps, "reps")];
      if (!l.bodyweight) vs.push(c.volume === 0 ? "the same kg moved" : `${Math.abs(c.volume)} kg ${c.volume > 0 ? "more" : "less"} moved`);
      if (c.load != null) vs.push(c.load === 0 ? "the same load" : `${kg(Math.abs(c.load))} ${c.load > 0 ? "heavier" : "lighter"}`);
      const bySet = c.perSet.map(({ n, diff }) => `set ${n}, ${diff === 0 ? "the same" : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}`}`);
      lines.push(`  Against it: ${vs.join(", ")}.${bySet.length ? ` Set by set: ${bySet.join("; ")}.` : ""}`);
    }
  } else lines.push("  No earlier session of this lift on record.");
  if (l.pr) lines.push(l.bodyweight ? "  Most reps in a set on record." : "  A new best estimated one-rep max.");
  if (l.next) lines.push(`  The app's next step for it: "${l.next}"`);
  return lines.join("\n");
}

export function factsText(f: SessionFacts, opts: TextOptions = { timing: true }): string {
  const lines = [`${day(f.date)}. ${f.focus}${f.place === "gym" ? ", trained at the gym on the gym plan (barbell, cables, machines; a load is the total on the bar or the stack as shown)" : ""}. Training phase: ${f.phase.label}${f.phase.isDeload ? ", a deload week: sets are halved and load is not added" : ""}.`];
  lines.push(`Done: ${f.setsDone} of ${f.setsPlanned} planned sets; ${f.liftsComplete} of ${f.liftsPlanned} lifts complete, ${f.liftsStarted} started.${f.offPlanSets ? ` Also ${plural(f.offPlanSets, "set")} of lifts outside that day's programme.` : ""}`);
  if (opts.timing) {
    lines.push(
      f.minutes != null
        ? `Time: ${plural(f.minutes, "minute")} from the first tick to the last${f.medianGapS != null ? `; a median of ${f.medianGapS} seconds between ticks within a lift (that is the set itself plus the rest; the plan rests 90 seconds)` : ""}.`
        : "Time between sets: not recorded for these sets.",
    );
  }
  const done = f.lifts.reduce((a, l) => a + l.done, 0);
  lines.push(`Effort tapped on ${f.rated} of ${done} done sets. Easy means 3 or more reps left, hard 1 to 2, all out none.`);
  lines.push("", ...f.lifts.map((l) => liftText(l, opts)));
  return lines.join("\n");
}

/** Every number a text holds, "1,450" read as 1450. */
export function numbersIn(text: string): number[] {
  return [...text.replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}
