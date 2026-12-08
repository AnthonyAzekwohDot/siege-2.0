"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReviewView } from "@/server/coach/workout";
import {
  rateSet,
  getOrCreateDailyLog,
  getAllLogs,
  updateSteps,
  addMeal,
  deleteMeal,
  toggleMorningWalk,
  toggleEveningWalk,
  toggleFruit,
  updateWater,
  getOrCreateMindLog,
  getAllMindLogs,
  addMindEntry,
  updateMindEntry,
  startMindTimer,
  stopMindTimer,
  toggleMinimumWinMode,
  getUserProfile,
  updateUserProfile,
  getOrCreateNutritionSummary,
  getNutritionSummaries,
  addExertion,
  deleteExertion,
  getDailyLogsHistory,
  generateInsight,
  upsertSet,
  getExerciseHistory,
} from "@/lib/queries";
import type { InsertMeal, InsertExertion, UpdateUserProfile, MindLogEntry, SetEntry, DailyLog, Place } from "@/lib/types";

// ============ QUERY HOOKS ============

export function useDailyLog(date: string) {
  return useQuery({
    queryKey: ["daily-log", date],
    queryFn: () => getOrCreateDailyLog(date),
  });
}

export function useAllLogs() {
  return useQuery({
    queryKey: ["all-logs"],
    queryFn: () => getAllLogs(),
  });
}

export function useMindLog(date: string) {
  return useQuery({
    queryKey: ["mind-log", date],
    queryFn: () => getOrCreateMindLog(date),
  });
}

export function useUserProfile() {
  return useQuery({
    queryKey: ["user-profile"],
    queryFn: () => getUserProfile(),
  });
}

export function useNutritionSummary(date: string) {
  return useQuery({
    queryKey: ["nutrition-summary", date],
    queryFn: () => getOrCreateNutritionSummary(date),
  });
}

export function useNutritionHistory(days: number) {
  return useQuery({
    queryKey: ["nutrition-history", days],
    queryFn: () => getNutritionSummaries(days),
  });
}

export function useDailyLogsHistory(days: number) {
  return useQuery({
    queryKey: ["daily-logs-history", days],
    queryFn: () => getDailyLogsHistory(days),
  });
}

export function useInsight(date: string) {
  return useQuery({
    queryKey: ["insight", date],
    queryFn: () => generateInsight(date),
  });
}

// ============ MUTATION HOOKS ============

export function useUpdateSteps() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, steps }: { date: string; steps: number }) =>
      updateSteps(date, steps),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useAddMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, meal }: { date: string; meal: InsertMeal }) =>
      addMeal(date, meal),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useDeleteMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, mealId }: { date: string; mealId: string }) =>
      deleteMeal(date, mealId),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useToggleMorningWalk() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date }: { date: string }) => toggleMorningWalk(date),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useToggleEveningWalk() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date }: { date: string }) => toggleEveningWalk(date),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useToggleFruit() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date }: { date: string }) => toggleFruit(date),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
    },
  });
}

export function useUpdateWater() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, bottles }: { date: string; bottles: number }) =>
      updateWater(date, bottles),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", variables.date] });
    },
  });
}

export function useAddMindEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, entry }: { date: string; entry: { blockId: string; blockTitle: string; category: string; plannedMinutes: number; description?: string } }) =>
      addMindEntry(date, entry),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["mind-log", variables.date] });
    },
  });
}

export function useUpdateMindEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, entryId, update }: { date: string; entryId: string; update: Partial<MindLogEntry> }) =>
      updateMindEntry(date, entryId, update),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["mind-log", variables.date] });
    },
  });
}

export function useStartMindTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, blockId }: { date: string; blockId: string }) =>
      startMindTimer(date, blockId),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["mind-log", variables.date] });
    },
  });
}

export function useStopMindTimer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date }: { date: string }) => stopMindTimer(date),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["mind-log", variables.date] });
    },
  });
}

export function useToggleMinimumWinMode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date }: { date: string }) => toggleMinimumWinMode(date),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["mind-log", variables.date] });
    },
  });
}

export function useUpdateUserProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (update: UpdateUserProfile) => updateUserProfile(update),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["user-profile"] });
    },
  });
}

export function useExerciseHistory(exerciseName: string, enabled = true) {
  return useQuery({
    queryKey: ["exercise-history", exerciseName],
    queryFn: () => getExerciseHistory(exerciseName),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useLogSet(date: string) {
  const queryClient = useQueryClient();
  return useMutation<
    DailyLog,
    Error,
    { exerciseName: string; setIndex: number; entry: SetEntry; requiredSets?: number; place?: Place },
    { previous?: DailyLog }
  >({
    // Serialize all set writes for the day so the read-modify-write of the
    // exercise_logs JSONB can't race and drop a set (last-write-wins).
    scope: { id: `logset-${date}` },
    // The coach's review waits on this key until the day's last set has been saved.
    mutationKey: ["logset", date],
    // The plan on screen goes with the set: the day is filed under the place its lifts were shown in.
    mutationFn: ({ exerciseName, setIndex, entry, requiredSets, place }) =>
      upsertSet(date, exerciseName, setIndex, entry, requiredSets ?? null, place ?? null),
    onMutate: async ({ exerciseName, setIndex, entry, requiredSets, place }) => {
      await queryClient.cancelQueries({ queryKey: ["daily-log", date] });
      const previous = queryClient.getQueryData<DailyLog>(["daily-log", date]);
      if (previous) {
        const logs: Record<string, SetEntry[]> = { ...(previous.exercise_logs ?? {}) };
        const sets = [...(logs[exerciseName] ?? [])];
        sets[setIndex] = entry;
        logs[exerciseName] = sets;
        // The same rule as the server: done when every prescribed set is done.
        const anyDone = sets.filter((s) => s && s.done).length >= Math.max(1, requiredSets ?? 1);
        let completed = previous.completed_exercises;
        if (anyDone && !completed.includes(exerciseName)) completed = [...completed, exerciseName];
        else if (!anyDone && completed.includes(exerciseName)) completed = completed.filter((e) => e !== exerciseName);
        queryClient.setQueryData<DailyLog>(["daily-log", date], {
          ...previous,
          exercise_logs: logs,
          completed_exercises: completed,
          ...(place ? { place } : {}),
        });
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(["daily-log", date], context.previous);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(["daily-log", date], data);
      queryClient.invalidateQueries({ queryKey: ["exercise-history"] });
      // A review on screen learns whether these sets still match it.
      if (queryClient.getQueryData<ReviewView>(["session-review", date])?.review) queryClient.invalidateQueries({ queryKey: ["session-review", date] });
    },
  });
}

/** How hard a set felt, saved in the same queue as the day's ticks so it lands after the tick it rates.
 *  The server merges it only into a set still done, so a tick that failed is never ticked by its effort; on
 *  failure the day is read again rather than restored from a snapshot that may hold that failed tick. */
export function useRateSet(date: string) {
  const queryClient = useQueryClient();
  return useMutation<DailyLog, Error, { exerciseName: string; setIndex: number; rpe: number; onSaved?: () => void; onFailed?: () => void }>({
    scope: { id: `logset-${date}` },
    mutationKey: ["logset", date],
    mutationFn: ({ exerciseName, setIndex, rpe }) => rateSet(date, exerciseName, setIndex, rpe),
    onMutate: ({ exerciseName, setIndex, rpe }) => {
      const log = queryClient.getQueryData<DailyLog>(["daily-log", date]);
      const sets = log?.exercise_logs?.[exerciseName];
      if (!log || !sets?.[setIndex]?.done) return;
      queryClient.setQueryData<DailyLog>(["daily-log", date], { ...log, exercise_logs: { ...log.exercise_logs, [exerciseName]: sets.map((x, i) => (i === setIndex ? { ...x, rpe } : x)) } });
    },
    onSuccess: (data, v) => {
      queryClient.setQueryData(["daily-log", date], data);
      if (queryClient.getQueryData<ReviewView>(["session-review", date])?.review) queryClient.invalidateQueries({ queryKey: ["session-review", date] });
      v.onSaved?.();
    },
    onError: (_e, v) => {
      queryClient.invalidateQueries({ queryKey: ["daily-log", date] });
      v.onFailed?.();
    },
  });
}

/** The coach's review of a training day (src/server/coach/review.ts): read here; the voice coach writes it.
 *  While one is being written (on this phone or another), it is read again every few seconds. */
export function useSessionReview(date: string, enabled: boolean) {
  return useQuery({
    queryKey: ["session-review", date],
    queryFn: async (): Promise<ReviewView> => {
      const r = await fetch(`/api/coach/review?date=${encodeURIComponent(date)}`, { headers: { "x-tz": Intl.DateTimeFormat().resolvedOptions().timeZone }, cache: "no-store" });
      if (r.status === 401) window.location.assign("/pair");
      if (!r.ok) throw new Error(`The review could not be read (${r.status}).`);
      return (await r.json()) as ReviewView;
    },
    enabled,
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.pending ? 3000 : false),
  });
}

export function useAddExertion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, exertion }: { date: string; exertion: InsertExertion }) =>
      addExertion(date, exertion),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}

export function useDeleteExertion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, exertionId }: { date: string; exertionId: string }) =>
      deleteExertion(date, exertionId),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["nutrition-summary", variables.date] });
    },
  });
}
