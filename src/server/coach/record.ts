// What the coach knows: a plain-text record of the owner's training, food, body and practice, built on
// the server from the same functions the screens use, so the coach and the app always agree. Facts only,
// each one from his own logs or settings; anything not logged is said to be not logged, never guessed.
import { createHash } from "node:crypto";
import { format, parseISO, subDays } from "date-fns";
import * as Q from "@/server/queries";
import { BODYWEIGHT_LIFTS, getTrainingPhase, planFor, resolvePlace } from "@/lib/constants";
import { getSprintProgress, defaultProteinFloor, totalProtein } from "@/lib/sprint";
import { getProgressionTarget, byExerciseFromLogs, recentPRs } from "@/lib/overload";
import { calculateBMR, calculateTDEE, calculateDailyBudget, calculateWeightEMA, effectiveDeficit, linearRatePerDay, MINIMUM_CALORIE_BUDGET } from "@/lib/calculations";
import { computeLineHeld } from "@/lib/adherence";
import type { DailyLog, DailyNutritionSummary, MindDailyLog } from "@/lib/types";
import { effortOf, effortWords } from "@/lib/effort";
import { lastWorkoutText } from "./workout";

const n = (x: number) => Math.round(x).toLocaleString("en-GB");
const kg = (x: number) => `${Math.round(x * 10) / 10} kg`;

export function localDay(tz: string, d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export interface Record {
  text: string;
  hash: string;
  today: string;
}

export async function buildRecord(tz: string): Promise<Record> {
  const today = localDay(tz);
  const [profile, logs, summaries, minds, weights] = await Promise.all([
    Q.getUserProfile(),
    Q.getDailyLogsHistory(120),
    Q.getNutritionSummaries(21),
    Q.getMindLogsHistory(14),
    Q.getWeightHistory(120),
  ]);
  const logBy = new Map(logs.map((l: DailyLog) => [l.date, l]));
  const sumBy = new Map(summaries.map((s: DailyNutritionSummary) => [s.date, s]));
  const mindBy = new Map(minds.map((m: MindDailyLog) => [m.date, m]));
  const lines: string[] = [];

  // ---- Body and targets ----
  const lastWeigh = weights.length ? weights[weights.length - 1] : null;
  const ema = calculateWeightEMA(weights.map((w) => w.weight_kg));
  const day0 = weights.length ? parseISO(weights[0].date).getTime() : 0;
  const recent = weights.filter((w) => w.date >= format(subDays(parseISO(today), 28), "yyyy-MM-dd"));
  const rate = linearRatePerDay(recent.map((w) => ({ day: (parseISO(w.date).getTime() - day0) / 86400000, value: w.weight_kg })));
  const weightForTDEE = ema ?? profile.weight_kg;
  const todaySummary = sumBy.get(today);
  const tdee = todaySummary?.tdee_snapshot ?? calculateTDEE(calculateBMR(weightForTDEE, profile.height_cm, profile.age, profile.sex), profile.activity_level);
  const deficit = effectiveDeficit(tdee, todaySummary?.deficit_target_snapshot ?? profile.deficit_target);
  const budget = calculateDailyBudget(tdee, deficit);
  const floor = profile.protein_floor_g ?? defaultProteinFloor(profile.goal_weight_kg ?? null, profile.weight_kg);
  lines.push("## Body and targets");
  lines.push(`${profile.sex === "male" ? "Male" : "Female"}, ${profile.age}, ${profile.height_cm} cm. Activity level in Settings: ${profile.activity_level}.${profile.has_asthma ? " Has asthma (from his settings)." : ""}`);
  lines.push(
    lastWeigh
      ? `Latest weigh-in ${kg(lastWeigh.weight_kg)} on ${lastWeigh.date}; trend weight ${kg(ema ?? lastWeigh.weight_kg)}; ${rate == null ? "not enough weigh-ins for a rate" : `changing ${(rate * 7).toFixed(2)} kg a week over the last four weeks`}.`
      : `No weigh-in logged. The profile says ${profile.weight_kg} kg, which may be out of date: it was the app's starting value.`,
  );
  lines.push(`Goal weight: ${profile.goal_weight_kg ? kg(profile.goal_weight_kg) : "not set"}.`);
  lines.push(`Maintenance ${n(tdee)} kcal a day (Mifflin-St Jeor times activity; activity is inside it, so exercise is never added back). Deficit target ${n(profile.deficit_target)}${deficit < profile.deficit_target ? `, held to ${n(deficit)} because the budget never goes below ${n(MINIMUM_CALORIE_BUDGET)}` : ""}. Daily eating budget ${n(budget)} kcal.`);
  lines.push(`Protein floor ${n(floor)} g a day (${profile.protein_floor_g ? "set by him" : profile.goal_weight_kg ? "1.8 g per kg of goal weight" : "1.8 g per kg of the profile weight, because no goal weight is set"}).`);

  // ---- The sprint ----
  const sprint = getSprintProgress(profile.sprint_start_date, today);
  const phase = getTrainingPhase(profile.sprint_start_date, today);
  lines.push("", "## The 90-day sprint");
  if (!profile.sprint_start_date) lines.push("Not started: no start date (Day 0) set in Settings.");
  else if (sprint.notStarted) lines.push(`Starts ${profile.sprint_start_date}.`);
  else lines.push(`Day ${sprint.day} of 90 (started ${profile.sprint_start_date}), ${sprint.daysLeft} days left. Training phase: ${phase.label}${phase.isDeload ? ", a deload week: working sets are halved and loads are not raised" : ""}. Phases: Base weeks 1-4, Build 5-8, Deload 9, Peak 10-12, Deload and test 13.`);

  // ---- Today ----
  const weekday = format(parseISO(today), "EEEE").toLowerCase();
  const todayLog = logBy.get(today);
  const place = resolvePlace(todayLog?.place, profile.training_place);
  const plan = planFor(place, weekday);
  lines.push("", `## Today, ${format(parseISO(today), "EEEE d MMMM")}`);
  if (plan) {
    lines.push(`Planned: ${plan.focus}${plan.isRestDay ? " (a rest day)" : ""}. ${plan.purpose ?? ""}`.trim());
    const histories = await Promise.all(plan.exercises.map((e) => Q.getExerciseHistory(e.name, 120)));
    plan.exercises.forEach((e, i) => {
      const sets = Math.max(1, Math.round(e.sets * phase.setMultiplier));
      const t = getProgressionTarget(e, histories[i], today, sets, phase.isDeload);
      const doneToday = (todayLog?.exercise_logs?.[e.name] ?? []).filter((s) => s?.done);
      const felt = (rpe?: number) => {
        const e = effortOf(rpe);
        return e ? ` (${effortWords(e)})` : "";
      };
      const logged = doneToday.length ? ` Done today: ${doneToday.map((s) => `${s.load != null ? `${s.load} kg x ${s.reps}` : `${s.reps} reps`}${felt(s.rpe)}`).join(", ")}.` : "";
      lines.push(`- ${e.name}: ${sets} x ${e.reps}. Last time: ${t.lastSummary ?? "never logged"}. Plan: ${t.suggestion}${logged}`);
    });
    lines.push(
      place === "gym"
        ? "Where: at the gym today, on the gym plan (the Workout page's Home or Gym switch; the same week with barbell, cable and machine lifts in the same slots). A load is the total on the bar, the bar included, or the stack as the machine shows it. A lift he also does at home shares one history; a gym-only lift has its own, so \"never logged\" there means never at the gym, not a missed session."
        : "Where: at home today, on the dumbbell plan (the Workout page's Home or Gym switch; the gym plan is the same week with barbell, cable and machine lifts). His dumbbells go heavier than 15 kg (he said so on 16 November 2026), so load goes up as the plan says. The programme's home notes (slower lowering, pauses, one side) are extra ways to make a lift harder, not a reason to hold the load.",
    );
  }
  if (todayLog) {
    const eaten = todayLog.meals.reduce((s, m) => s + m.calories, 0);
    lines.push(
      todayLog.meals.length
        ? `Food so far: ${n(eaten)} of ${n(budget)} kcal, protein ${totalProtein(todayLog.meals)} of ${n(floor)} g. Meals: ${todayLog.meals.map((m) => `${m.name} (${n(m.calories)} kcal${m.proteinG != null ? `, ${Math.round(m.proteinG)} g protein` : ""})`).join("; ")}.`
        : "No food logged yet today.",
    );
    lines.push(`Steps ${n(todayLog.steps)} of ${n(todayLog.steps_goal)}. Walks: morning ${todayLog.morning_walk_completed ? "done" : "not yet"}, evening ${todayLog.evening_walk_completed ? "done" : "not yet"}. Water ${todayLog.water_bottles} of ${todayLog.water_goal} bottles.`);
  } else lines.push("Nothing logged yet today.");
  const mindToday = mindBy.get(today);
  if (mindToday?.entries.length) lines.push(`Art practice today: ${mindToday.entries.map((m) => `${m.blockTitle} (${m.status}, ${m.actualMinutes} of ${m.plannedMinutes} min)`).join("; ")}.`);

  // ---- The last two weeks ----
  lines.push("", "## The last 14 days (newest first). kcal eaten | protein g | steps | weight | workout | art minutes | line held");
  for (let i = 1; i <= 14; i++) {
    const d = format(subDays(parseISO(today), i), "yyyy-MM-dd");
    const log = logBy.get(d);
    const mind = mindBy.get(d);
    if (!log && !mind) {
      lines.push(`${d}: nothing logged`);
      continue;
    }
    const eaten = log?.meals.length ? n(log.meals.reduce((s, m) => s + m.calories, 0)) : "not logged";
    const protein = log?.meals.length ? String(totalProtein(log.meals)) : "-";
    const sessions = Object.values(log?.exercise_logs ?? {}).flat().filter((s) => s?.done).length;
    const art = (mind?.entries ?? []).reduce((s, e) => s + (e.actualMinutes ?? 0), 0);
    const held = computeLineHeld(d, log, sumBy.get(d), mind, profile).held;
    lines.push(`${d}: ${eaten} | ${protein} | ${n(log?.steps ?? 0)} | ${log?.weight_kg != null ? kg(log.weight_kg) : "-"} | ${sessions ? `${sessions} sets` : "none"} | ${art || 0} | ${profile.sprint_start_date && d >= profile.sprint_start_date ? (held ? "yes" : "no") : "before the sprint"}`);
  }

  // ---- The last workout, set by set, and the coach's review of it ----
  const lastWorkout = await lastWorkoutText(today);
  lines.push("", "## His last workout, set by set (worked out by the app; effort is what he tapped after each set)");
  lines.push(lastWorkout ?? "No workout logged in the last 120 days.");

  // ---- Strength ----
  const prs = recentPRs(byExerciseFromLogs(logs), BODYWEIGHT_LIFTS, 8);
  lines.push("", "## Best sets on record (last 120 days)");
  lines.push(prs.length ? prs.map((p) => `${p.exercise}: ${p.value} (${p.date})`).join("; ") : "None logged.");

  const text = lines.join("\n");
  return { text, hash: createHash("sha256").update(text).digest("hex").slice(0, 16), today };
}
