// The browser side of Siege's data. Every function here runs on the server (src/server/queries.ts),
// reached through POST /api/data: same names, same arguments, same results, so nothing that calls
// them changed when the data moved from Supabase to Neon. The device's time zone goes with each
// call, because "today" and meal times were always worked out in local time.
import type * as S from "@/server/queries";

export type { ExerciseSession } from "@/server/queries";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fn = (...args: any[]) => Promise<any>;

export class DataError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function call(fn: string, args: unknown[]): Promise<unknown> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const r = await fetch("/api/data", {
    method: "POST",
    headers: { "content-type": "application/json", "x-tz": tz },
    body: JSON.stringify({ fn, args }),
  });
  const body = (await r.json().catch(() => null)) as { data?: unknown; error?: string; code?: string } | null;
  // This device is not signed in (or was signed out from another): go and sign in.
  if (r.status === 401 && typeof window !== "undefined" && window.location.pathname !== "/pair") window.location.assign("/pair");
  if (!r.ok) throw new DataError(body?.error ?? `Request failed (${r.status})`, r.status, body?.code);
  return body?.data ?? null;
}

const rpc = <F extends Fn>(name: string) => ((...args: Parameters<F>) => call(name, args)) as F;

export const getOrCreateDailyLog = rpc<typeof S.getOrCreateDailyLog>("getOrCreateDailyLog");
export const getAllLogs = rpc<typeof S.getAllLogs>("getAllLogs");
export const updateSteps = rpc<typeof S.updateSteps>("updateSteps");
export const addMeal = rpc<typeof S.addMeal>("addMeal");
export const deleteMeal = rpc<typeof S.deleteMeal>("deleteMeal");
export const toggleMorningWalk = rpc<typeof S.toggleMorningWalk>("toggleMorningWalk");
export const toggleEveningWalk = rpc<typeof S.toggleEveningWalk>("toggleEveningWalk");
export const toggleFruit = rpc<typeof S.toggleFruit>("toggleFruit");
export const updateWater = rpc<typeof S.updateWater>("updateWater");
export const getOrCreateMindLog = rpc<typeof S.getOrCreateMindLog>("getOrCreateMindLog");
export const getAllMindLogs = rpc<typeof S.getAllMindLogs>("getAllMindLogs");
export const getMindLogsHistory = rpc<typeof S.getMindLogsHistory>("getMindLogsHistory");
export const addMindEntry = rpc<typeof S.addMindEntry>("addMindEntry");
export const updateMindEntry = rpc<typeof S.updateMindEntry>("updateMindEntry");
export const startMindTimer = rpc<typeof S.startMindTimer>("startMindTimer");
export const stopMindTimer = rpc<typeof S.stopMindTimer>("stopMindTimer");
export const toggleMinimumWinMode = rpc<typeof S.toggleMinimumWinMode>("toggleMinimumWinMode");
export const getUserProfile = rpc<typeof S.getUserProfile>("getUserProfile");
export const updateUserProfile = rpc<typeof S.updateUserProfile>("updateUserProfile");
export const getOrCreateNutritionSummary = rpc<typeof S.getOrCreateNutritionSummary>("getOrCreateNutritionSummary");
export const getNutritionSummaries = rpc<typeof S.getNutritionSummaries>("getNutritionSummaries");
export const addExertion = rpc<typeof S.addExertion>("addExertion");
export const updateExertion = rpc<typeof S.updateExertion>("updateExertion");
export const deleteExertion = rpc<typeof S.deleteExertion>("deleteExertion");
export const syncWorkoutExertion = rpc<typeof S.syncWorkoutExertion>("syncWorkoutExertion");
export const syncStepsExertion = rpc<typeof S.syncStepsExertion>("syncStepsExertion");
export const logWeight = rpc<typeof S.logWeight>("logWeight");
export const getWeightHistory = rpc<typeof S.getWeightHistory>("getWeightHistory");
export const getDailyLogsHistory = rpc<typeof S.getDailyLogsHistory>("getDailyLogsHistory");
export const generateInsight = rpc<typeof S.generateInsight>("generateInsight");
export const markInsightShown = rpc<typeof S.markInsightShown>("markInsightShown");
export const dismissInsight = rpc<typeof S.dismissInsight>("dismissInsight");
export const getTonightLockStatus = rpc<typeof S.getTonightLockStatus>("getTonightLockStatus");
export const markTonightLockShown = rpc<typeof S.markTonightLockShown>("markTonightLockShown");
export const logSafeMeal = rpc<typeof S.logSafeMeal>("logSafeMeal");
export const logWalkPreset = rpc<typeof S.logWalkPreset>("logWalkPreset");
export const upsertSet = rpc<typeof S.upsertSet>("upsertSet");
export const rateSet = rpc<typeof S.rateSet>("rateSet");
export const setWorkoutPlace = rpc<typeof S.setWorkoutPlace>("setWorkoutPlace");
export const getExerciseHistory = rpc<typeof S.getExerciseHistory>("getExerciseHistory");
export const getBenchmarks = rpc<typeof S.getBenchmarks>("getBenchmarks");
export const upsertBenchmark = rpc<typeof S.upsertBenchmark>("upsertBenchmark");
export const savePushSubscription = rpc<typeof S.savePushSubscription>("savePushSubscription");
export const deletePushSubscription = rpc<typeof S.deletePushSubscription>("deletePushSubscription");
