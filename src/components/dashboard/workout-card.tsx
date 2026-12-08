"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Footprints,
  Info,
  ArrowUp,
  Minus,
  Plus,
  Trophy,
  Timer,
  X,
  Headphones,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { DaySchedule, Exercise, SetEntry, PhaseInfo, DailyLog, Place } from "@/lib/types";
import { useLogSet, useExerciseHistory } from "@/hooks/use-queries";
import type { ExerciseSession } from "@/lib/queries";
import { getProgressionTarget } from "@/lib/overload";
import { ExerciseSheet } from "@/components/dashboard/exercise-sheet";
import { Portal } from "@/components/ui/portal";
import { useVoiceCoach } from "@/components/voice/voice-coach";
import { EffortChips } from "@/components/voice/effort-chips";
import { SessionReviewBlock } from "@/components/dashboard/session-review";
import { useToday } from "@/hooks/use-date";

interface WorkoutCardProps {
  schedule: DaySchedule;
  date: string;
  exerciseLogs: Record<string, SetEntry[]>;
  morningWalkCompleted: boolean;
  eveningWalkCompleted: boolean;
  phase: PhaseInfo;
  /** Where this day is trained, and the switch that changes it. Without onPlaceChange there is no switch. */
  place?: Place;
  onPlaceChange?: (place: Place) => void;
  placeSaving?: boolean;
  placeError?: boolean;
  onToggleMorningWalk: () => void;
  onToggleEveningWalk: () => void;
  className?: string;
}

const PLACE_LABEL: Record<Place, string> = { home: "Home", gym: "Gym" };

function est1RM(load: number | null, reps: number | null): number {
  if (load == null || reps == null || reps <= 0) return 0;
  return load * (1 + reps / 30);
}

/** Best loaded est-1RM and best bodyweight rep count across prior sessions. */
function bestFrom(sessions: ExerciseSession[], excludeDate: string) {
  let bestE1RM = 0;
  let bestReps = 0;
  for (const s of sessions) {
    if (s.date === excludeDate) continue;
    for (const set of s.sets) {
      if (!set?.done) continue; // a record is a set done, never one only typed in
      bestE1RM = Math.max(bestE1RM, est1RM(set.load, set.reps));
      if (set.reps != null) bestReps = Math.max(bestReps, set.reps);
    }
  }
  return { bestE1RM, bestReps };
}

export function WorkoutCard({
  schedule,
  date,
  exerciseLogs,
  morningWalkCompleted,
  eveningWalkCompleted,
  phase,
  place = "home",
  onPlaceChange,
  placeSaving = false,
  placeError = false,
  onToggleMorningWalk,
  onToggleEveningWalk,
  className,
}: WorkoutCardProps) {
  // The rest timer and the voice coach are shared (src/components/voice/voice-coach.tsx): a ticked set starts
  // the rest there, with or without a session.
  const voice = useVoiceCoach();
  const today = useToday();

  const exercises = schedule.exercises;
  const doneCount = exercises.filter(
    (e) => (exerciseLogs[e.name] ?? []).some((s) => s && s.done)
  ).length;

  return (
    <Card className={cn("", className)}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{schedule.focus}</CardTitle>
          <Badge variant="secondary" className="text-xs">
            {phase.label}
          </Badge>
        </div>
        {onPlaceChange && exercises.length > 0 && (
          <div className="mt-2">
            <div role="group" aria-label="Where you are training" className="grid grid-cols-2 gap-1 rounded-xl bg-[hsl(var(--muted))] p-1">
              {(["home", "gym"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={place === p}
                  // A voice session is reading this plan aloud: the plan does not change under it.
                  disabled={placeSaving || voice.active}
                  onClick={() => place !== p && onPlaceChange(p)}
                  className={cn(
                    "h-11 rounded-lg text-sm font-semibold transition-colors disabled:opacity-60",
                    place === p
                      ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] active:bg-[hsl(var(--card))]"
                  )}
                >
                  {PLACE_LABEL[p]}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-[hsl(var(--muted-foreground))]">
              {place === "gym"
                ? "Gym plan: barbell, cables and machines in the same slots. Your dumbbell logs are kept."
                : "Home plan: dumbbells and bodyweight."}
            </p>
            {placeError && (
              <p role="alert" className="mt-1 text-xs font-medium text-[hsl(var(--foreground))]">
                That did not save. Check the connection and tap again.
              </p>
            )}
          </div>
        )}
        {date === today && exercises.length > 0 && !voice.active && !placeSaving && (
          <button
            type="button"
            onClick={() => voice.start({ date, focus: schedule.focus, names: exercises.map((e) => e.name) })}
            className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-[hsl(var(--input))] text-sm font-semibold active:bg-[hsl(var(--muted))]"
          >
            <Headphones className="h-4 w-4" aria-hidden="true" />
            Coach me through it
          </button>
        )}
        <p className="text-xs text-[hsl(var(--muted-foreground))]">{schedule.purpose}</p>
        {phase.isDeload && (
          <p className="mt-1 text-xs font-medium text-[hsl(var(--chart-4))]">
            Deload week: sets are cut, leave reps in the tank. Recover, do not push.
          </p>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
        {/* Walks */}
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={morningWalkCompleted} onCheckedChange={onToggleMorningWalk} />
            <Footprints className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
            <span className={cn("text-sm", morningWalkCompleted && "line-through text-[hsl(var(--muted-foreground))]")}>
              AM Walk
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={eveningWalkCompleted} onCheckedChange={onToggleEveningWalk} />
            <Footprints className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
            <span className={cn("text-sm", eveningWalkCompleted && "line-through text-[hsl(var(--muted-foreground))]")}>
              PM Walk
            </span>
          </label>
        </div>

        {exercises.length === 0 ? (
          <p className="py-3 text-sm text-[hsl(var(--muted-foreground))]">
            Rest day. The work today is the walk.
          </p>
        ) : (
          <>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {doneCount}/{exercises.length} exercises · beat last session, even by one rep
            </p>
            <div className="space-y-2">
              {exercises.map((ex) => (
                <ExerciseLogger
                  key={ex.name}
                  exercise={ex}
                  date={date}
                  todaySets={exerciseLogs[ex.name] ?? []}
                  phase={phase}
                  place={place}
                />
              ))}
            </div>
            <SessionReviewBlock date={date} exerciseLogs={exerciseLogs} />
          </>
        )}
      </CardContent>

      {/* During a voice session the coach bar carries the rest instead. */}
      {voice.restEndsAt && !voice.active && <RestTimer endsAt={voice.restEndsAt} onClose={voice.skipRest} onAdd={voice.addRest} />}
    </Card>
  );
}

// ---------- One exercise: cues + per-set logging ----------

function ExerciseLogger({
  exercise,
  date,
  todaySets,
  phase,
  place,
}: {
  exercise: Exercise;
  date: string;
  todaySets: SetEntry[];
  phase: PhaseInfo;
  /** The plan this lift is shown in: saved with each set. */
  place: Place;
}) {
  const voice = useVoiceCoach();
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const queryClient = useQueryClient();
  const logSet = useLogSet(date);
  const { data: history = [] } = useExerciseHistory(exercise.name);

  const targetSets = Math.max(1, Math.round(exercise.sets * phase.setMultiplier));
  const target = getProgressionTarget(exercise, history, date, targetSets, phase.isDeload);
  const { bestE1RM, bestReps } = bestFrom(history, date);

  // The session before the day being logged, so backfilling a past day never seeds a later day's numbers.
  const prevSession = history.find((s) => s.date < date);
  const [lo] = exercise.repRange ?? [Number(exercise.reps) || 10];

  function defaultsFor(index: number): { load: number | null; reps: number | null } {
    const existing = todaySets[index];
    if (existing) return { load: existing.load, reps: existing.reps };
    const prevSet = prevSession?.sets?.[index] ?? prevSession?.sets?.[prevSession.sets.length - 1];
    if (exercise.isBodyweight) return { load: null, reps: prevSet?.reps ?? 0 };
    // When the plan says "level up", seed the new working load (and the bottom of
    // the range) so the prefilled row matches the target instead of last week's load.
    if (target.readyToLevelUp && target.workingLoad != null) {
      return { load: target.workingLoad, reps: exercise.repRange?.[0] ?? lo };
    }
    if (prevSet) return { load: prevSet.load ?? exercise.startLoad ?? 15, reps: prevSet.reps ?? lo };
    // A lift with no session before this one: the set above it today, so a load found once is not
    // tapped in again for every set, and before that the lift's own starting load.
    const above = todaySets.slice(0, index).reverse().find((s) => s && s.load != null);
    return { load: above?.load ?? exercise.startLoad ?? 15, reps: lo };
  }

  function commit(index: number, change: { loadDelta?: number; repsDelta?: number; toggleDone?: boolean }) {
    // Read the freshest set from cache and apply a RELATIVE change, so rapid
    // taps compose (deltas) instead of collapsing on a stale rendered value.
    const freshSets =
      queryClient.getQueryData<DailyLog>(["daily-log", date])?.exercise_logs?.[exercise.name] ?? todaySets;
    const base: SetEntry = freshSets[index] ?? {
      set: index + 1,
      ...defaultsFor(index),
      done: false,
      ts: new Date().toISOString(),
    };
    let load = base.load;
    let reps = base.reps;
    let done = base.done ?? false;
    if (change.loadDelta != null && load != null) load = Math.max(0, load + change.loadDelta);
    if (change.repsDelta != null) reps = Math.max(0, (reps ?? 0) + change.repsDelta);
    const wasDone = done;
    if (change.toggleDone) done = !done;
    const now = new Date().toISOString();
    const ticked = !wasDone && done;
    // doneAt is the tick's own time: an edit later moves `ts`, never this, so rest is read from ticks alone.
    const next: SetEntry = { ...base, load, reps, done, set: index + 1, ts: now, ...(ticked ? { doneAt: now } : {}) };
    logSet.mutate(
      { exerciseName: exercise.name, setIndex: index, entry: next, requiredSets: targetSets, place },
      // A save that fails is undone on screen by the cache; the coach forgets the tick too, and calls the set again.
      ticked ? { onError: () => voice.setUndone(date, exercise.name, index) } : undefined,
    );
    // The set itself travels with the event: the cache shows it ticked only once the save's update lands.
    if (ticked) voice.setDone(date, exercise.name, index, { load, reps }, isPR({ load, reps }));
    if (wasDone && !done) voice.setUndone(date, exercise.name, index);
  }

  // What this exercise shows right now, for the voice coach: the same numbers, so voice and screen agree.
  React.useEffect(() => {
    voice.publish(date, {
      name: exercise.name,
      reps: exercise.reps,
      repRange: exercise.repRange ?? null,
      bodyweight: !!exercise.isBodyweight,
      last: target.lastSummary,
      levelUp: target.readyToLevelUp,
      sets: Array.from({ length: targetSets }, (_, i) => {
        const v = todaySets[i] ?? defaultsFor(i);
        return { load: exercise.isBodyweight ? null : v.load, reps: v.reps, done: todaySets[i]?.done ?? false };
      }),
    });
  });

  function isPR(entry: { load: number | null; reps: number | null }): boolean {
    // Strict: a PR must BEAT the best, not tie it (matches the card's own copy).
    if (exercise.isBodyweight) return (entry.reps ?? 0) > bestReps && bestReps > 0;
    return est1RM(entry.load, entry.reps) > bestE1RM && bestE1RM > 0;
  }

  return (
    <div className="rounded-lg border border-[hsl(var(--border))] p-2.5">
      <button
        onClick={() => setSheetOpen(true)}
        className="flex w-full items-start justify-between gap-2 text-left"
        aria-label={`${exercise.name} guide and progress`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-sm font-semibold">{exercise.name}</p>
            <Info className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {targetSets} x {exercise.reps}
            {phase.isDeload && targetSets !== exercise.sets && " (deload)"}
          </p>
          {target.lastSummary && (
            <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">Last {target.lastSummary}</p>
          )}
        </div>
        {target.readyToLevelUp ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[hsl(var(--chart-3))/0.15] px-2 py-0.5 text-[10px] font-bold text-[hsl(var(--chart-3))]">
            <ArrowUp className="h-3 w-3" /> Level up
          </span>
        ) : (
          target.workingLoad != null && (
            <span className="shrink-0 text-[11px] font-semibold text-[hsl(var(--primary))]">
              aim {target.workingLoad}kg
            </span>
          )
        )}
      </button>

      <div className="mt-2 space-y-1">
        {Array.from({ length: targetSets }, (_, i) => {
          const entry = todaySets[i];
          const vals = entry ?? { ...defaultsFor(i), done: false };
          // Only badge a PR on a row the user has actually logged, not a prefilled default.
          const pr = entry != null && isPR(vals);
          return (
            <SetRow
              key={i}
              index={i}
              isBodyweight={!!exercise.isBodyweight}
              load={vals.load}
              reps={vals.reps}
              done={vals.done ?? false}
              pr={pr}
              onLoadDelta={(d) => commit(i, { loadDelta: d })}
              onRepsDelta={(d) => commit(i, { repsDelta: d })}
              onToggleDone={() => commit(i, { toggleDone: true })}
            />
          );
        })}
      </div>

      {logSet.isError && (
        <p className="mt-1.5 text-[11px] text-[hsl(var(--destructive))]">
          Could not save that set. If you just deployed, run the workout DB migration.
        </p>
      )}

      {sheetOpen && (
        <ExerciseSheet
          exercise={exercise}
          date={date}
          targetSets={targetSets}
          isDeload={phase.isDeload}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}

// ---------- One set row: steppers + done ----------

function SetRow({
  index,
  isBodyweight,
  load,
  reps,
  done,
  pr,
  onLoadDelta,
  onRepsDelta,
  onToggleDone,
}: {
  index: number;
  isBodyweight: boolean;
  load: number | null;
  reps: number | null;
  done: boolean;
  pr: boolean;
  onLoadDelta: (delta: number) => void;
  onRepsDelta: (delta: number) => void;
  onToggleDone: () => void;
}) {
  return (
    <div className={cn("flex items-center gap-1.5 rounded-xl px-1.5 py-1 transition-colors", done && "bg-[hsl(var(--chart-3))/0.1]")}>
      <span className="w-4 shrink-0 text-center text-xs font-semibold tabular-nums text-[hsl(var(--muted-foreground))]">{index + 1}</span>

      {!isBodyweight && <Stepper value={load ?? 0} unit="kg" onStep={onLoadDelta} />}

      <Stepper value={reps ?? 0} unit={isBodyweight ? "reps" : "reps"} onStep={onRepsDelta} />

      {pr && <Trophy className="h-4 w-4 shrink-0 text-[hsl(var(--chart-4))]" aria-label="Personal record" />}

      <button
        onClick={onToggleDone}
        aria-label={done ? "Mark set not done" : "Mark set done"}
        className={cn(
          "ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-all active:scale-90",
          done
            ? "border-[hsl(var(--chart-3))] bg-[hsl(var(--chart-3))] text-white"
            : "border-[hsl(var(--input))] text-[hsl(var(--muted-foreground))]"
        )}
      >
        <svg className="h-4 w-4" viewBox="0 0 12 12" fill="none">
          <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

// A connected segmented stepper: [ − | value | + ], one clean unit, 44px tall.
function Stepper({
  value,
  unit,
  onStep,
}: {
  value: number;
  unit: string;
  onStep: (delta: number) => void;
}) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-xl border border-[hsl(var(--input))]">
      <button
        onClick={() => onStep(-1)}
        aria-label={`decrease ${unit}`}
        className="grid h-11 w-9 place-items-center text-[hsl(var(--muted-foreground))] transition-colors active:bg-[hsl(var(--muted))]"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <div className="flex h-11 min-w-[2.85rem] flex-col items-center justify-center border-x border-[hsl(var(--input))] px-1">
        <span className="text-sm font-bold leading-none tabular-nums">{value}</span>
        <span className="mt-0.5 text-[8.5px] font-medium uppercase leading-none tracking-wide text-[hsl(var(--muted-foreground))]">{unit}</span>
      </div>
      <button
        onClick={() => onStep(1)}
        aria-label={`increase ${unit}`}
        className="grid h-11 w-9 place-items-center text-[hsl(var(--muted-foreground))] transition-colors active:bg-[hsl(var(--muted))]"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// ---------- Rest timer ----------

function RestTimer({ endsAt, onClose, onAdd }: { endsAt: number; onClose: () => void; onAdd: () => void }) {
  const voice = useVoiceCoach();
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const remaining = Math.max(0, Math.ceil((endsAt - now) / 1000));

  React.useEffect(() => {
    if (remaining === 0) {
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(200);
      const t = setTimeout(onClose, 1200);
      return () => clearTimeout(t);
    }
  }, [remaining, onClose]);

  return (
    // Pinned just below the header so it never covers the set you're logging. On the page body: inside the
    // glass card, whose blur makes the card the frame for "fixed", it scrolled with the card instead.
    <Portal>
    <div className="fixed inset-x-0 top-[calc(60px+env(safe-area-inset-top))] z-40 mx-auto flex max-w-2xl items-center px-4" role="region" aria-label="Rest">
      <div className={cn("flex-1 bg-[hsl(var(--foreground))] px-4 py-1 text-[hsl(var(--background))] shadow-lg", voice.effortFor ? "rounded-2xl pb-3" : "rounded-full")}>
        <div className="flex items-center gap-3">
          <Timer className="h-4 w-4 shrink-0" />
          <span className="text-sm font-bold tabular-nums">{remaining}s</span>
          <span className="text-xs opacity-70">rest</span>
          <button onClick={onAdd} className="ml-auto flex h-11 items-center rounded-full px-3 text-xs font-medium active:bg-white/15">
            <span className="rounded-full bg-white/15 px-2.5 py-1">+30s</span>
          </button>
          <button onClick={onClose} aria-label="skip rest" className="-mr-2 flex h-11 w-11 items-center justify-center rounded-full active:bg-white/15">
            <X className="h-4 w-4" />
          </button>
        </div>
        {voice.effortFor && <EffortChips target={voice.effortFor} onDone={voice.clearEffort} />}
      </div>
    </div>
    </Portal>
  );
}
