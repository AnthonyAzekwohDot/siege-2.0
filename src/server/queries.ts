// Moved from the browser on 16 Nov 2026: these run on the server now, reached through /api/data.
// Unchanged apart from where the database client comes from.
import { db as supabase } from "@/server/db";
import { calculateBMR, calculateTDEE, calculateWeightEMA, WALK_CALORIES, CALORIES_PER_STEP } from "@/lib/calculations";

// Local dates and clock times are the request's zone (src/server/zone.ts), as they were the device's
// own when this code ran in the browser.
import { localDateStr, localDaysAgo, localClock, mondayOf } from "@/server/zone";

import type {
  DailyLog,
  MindDailyLog,
  MindLogEntry,
  UserProfile,
  DailyNutritionSummary,
  InsertMeal,
  InsertExertion,
  UpdateUserProfile,
  ExertionEntry,
  Meal,
  SetEntry,
  ArtBenchmark,
  Place,
} from "@/lib/types";

// ============ DAILY LOGS ============

export async function getOrCreateDailyLog(date: string): Promise<DailyLog> {
  const { data, error } = await supabase
    .from("daily_logs")
    .select("*")
    .eq("date", date)
    .maybeSingle();

  if (error) throw error;

  if (data) return data as DailyLog;

  const newLog: DailyLog = {
    id: crypto.randomUUID(),
    date,
    steps: 0,
    steps_goal: 15000,
    meals: [],
    calories_goal: 2400,
    fruit_eaten: false,
    completed_exercises: [],
    exercise_weights: {},
    morning_walk_completed: false,
    evening_walk_completed: false,
    water_bottles: 0,
    water_goal: 7,
    // Not chosen yet. Said outright: the column's own default is 'home', for a deployment that names no place.
    place: null,
  };

  const { data: inserted, error: insertError } = await supabase
    .from("daily_logs")
    .insert(newLog)
    .select()
    .single();

  if (insertError) {
    // Concurrent first-load race: another query inserted this date first.
    if ((insertError as { code?: string }).code === "23505") {
      const { data: existing } = await supabase
        .from("daily_logs")
        .select("*")
        .eq("date", date)
        .single();
      if (existing) return existing as DailyLog;
    }
    throw insertError;
  }
  return inserted as DailyLog;
}

// Fetch current log (row must already exist from page load's getOrCreate)
async function fetchDailyLog(date: string): Promise<DailyLog> {
  const { data, error } = await supabase
    .from("daily_logs")
    .select("*")
    .eq("date", date)
    .single();

  if (error) throw error;
  return data as DailyLog;
}

export async function getAllLogs(): Promise<DailyLog[]> {
  const { data, error } = await supabase
    .from("daily_logs")
    .select("*")
    .order("date", { ascending: false })
    .limit(365);

  if (error) throw error;
  return (data ?? []) as DailyLog[];
}

export async function updateSteps(date: string, steps: number): Promise<DailyLog> {
  const { data, error } = await supabase
    .from("daily_logs")
    .update({ steps })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;

  await syncStepsExertion(date, steps);

  return data as DailyLog;
}

export async function addMeal(date: string, meal: InsertMeal): Promise<DailyLog> {
  const log = await fetchDailyLog(date);

  // A photo meal's macros are the sum of what the photo found, whichever screen logged it (16 Nov 2026:
  // the Home screen sent them only inside the analysis, so its photo meals counted as zero protein).
  const items = meal.photoAnalysis?.detectedItems ?? [];
  const sum = (k: "proteinG" | "carbsG" | "fatG") =>
    items.length ? Math.round(items.reduce((s, i) => s + (i[k] ?? 0), 0) * 10) / 10 : undefined;
  const newMeal: Meal = {
    id: crypto.randomUUID(),
    name: meal.name,
    calories: meal.calories,
    loggedAt: new Date().toISOString(),
    source: meal.source,
    proteinG: meal.proteinG ?? sum("proteinG"),
    carbsG: meal.carbsG ?? sum("carbsG"),
    fatG: meal.fatG ?? sum("fatG"),
    photoAnalysis: meal.photoAnalysis,
  };

  const updatedMeals = [...log.meals, newMeal];

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ meals: updatedMeals })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyLog;
}

export async function deleteMeal(date: string, mealId: string): Promise<DailyLog> {
  const log = await fetchDailyLog(date);

  const updatedMeals = log.meals.filter((m) => m.id !== mealId);

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ meals: updatedMeals })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyLog;
}

// Exercise completion is derived from per-set logs (see upsertSet). The old
// direct completed_exercises toggle was removed so there is ONE writer and no
// way to bypass the set-log invariant.

export async function toggleMorningWalk(date: string): Promise<DailyLog> {
  const log = await fetchDailyLog(date);
  const newValue = !log.morning_walk_completed;

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ morning_walk_completed: newValue })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;

  await syncWorkoutExertion(date, "Morning Walk", WALK_CALORIES.morningWalk, newValue);

  return data as DailyLog;
}

export async function toggleEveningWalk(date: string): Promise<DailyLog> {
  const log = await fetchDailyLog(date);
  const newValue = !log.evening_walk_completed;

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ evening_walk_completed: newValue })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;

  await syncWorkoutExertion(date, "Evening Walk", WALK_CALORIES.eveningWalk, newValue);

  return data as DailyLog;
}

export async function toggleFruit(date: string): Promise<DailyLog> {
  const log = await fetchDailyLog(date);

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ fruit_eaten: !log.fruit_eaten })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyLog;
}

export async function updateWater(date: string, bottles: number): Promise<DailyLog> {
  const { data, error } = await supabase
    .from("daily_logs")
    .update({ water_bottles: bottles })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyLog;
}

// ============ MIND LOGS ============

export async function getOrCreateMindLog(date: string): Promise<MindDailyLog> {
  const { data, error } = await supabase
    .from("mind_logs")
    .select("*")
    .eq("date", date)
    .maybeSingle();

  if (error) throw error;

  if (data) return data as MindDailyLog;

  const newLog: MindDailyLog = {
    id: crypto.randomUUID(),
    date,
    entries: [],
    active_block_id: null,
    timer_started_at: null,
    minimum_win_mode: false,
  };

  const { data: inserted, error: insertError } = await supabase
    .from("mind_logs")
    .insert(newLog)
    .select()
    .single();

  if (insertError) {
    // Concurrent first-load race (e.g. two tabs).
    if ((insertError as { code?: string }).code === "23505") {
      const { data: existing } = await supabase
        .from("mind_logs")
        .select("*")
        .eq("date", date)
        .single();
      if (existing) return existing as MindDailyLog;
    }
    throw insertError;
  }
  return inserted as MindDailyLog;
}

async function fetchMindLog(date: string): Promise<MindDailyLog> {
  const { data, error } = await supabase
    .from("mind_logs")
    .select("*")
    .eq("date", date)
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

export async function getAllMindLogs(): Promise<MindDailyLog[]> {
  const { data, error } = await supabase
    .from("mind_logs")
    .select("*")
    .order("date", { ascending: false });

  if (error) throw error;
  return (data ?? []) as MindDailyLog[];
}

/** Mind logs within the last `days` (bounded — for the dashboard/progress
 *  adherence + verdict, which never need the full all-time history). */
export async function getMindLogsHistory(days: number): Promise<MindDailyLog[]> {
  const startDateStr = localDaysAgo(days);

  const { data, error } = await supabase
    .from("mind_logs")
    .select("*")
    .gte("date", startDateStr)
    .order("date", { ascending: false });

  if (error) throw error;
  return (data ?? []) as MindDailyLog[];
}

export async function addMindEntry(date: string, entry: { blockId: string; blockTitle: string; category: string; plannedMinutes: number; description?: string }): Promise<MindDailyLog> {
  const log = await fetchMindLog(date);

  const newEntry: MindLogEntry = {
    id: crypto.randomUUID(),
    date,
    blockId: entry.blockId,
    blockTitle: entry.blockTitle,
    category: entry.category as MindLogEntry["category"],
    plannedMinutes: entry.plannedMinutes,
    actualMinutes: 0,
    status: "pending",
    completedAt: undefined,
  };

  const updatedEntries = [...log.entries, newEntry];

  const { data, error } = await supabase
    .from("mind_logs")
    .update({ entries: updatedEntries })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

export async function updateMindEntry(date: string, entryId: string, update: Partial<MindLogEntry>): Promise<MindDailyLog> {
  const log = await fetchMindLog(date);

  const updatedEntries = log.entries.map((e) =>
    e.id === entryId ? { ...e, ...update } : e
  );
  // Closing the block whose timer is running stops that timer as well.
  const target = log.entries.find((e) => e.id === entryId);
  const closesRunning = Boolean(update.status && update.status !== "pending" && target && target.blockId === log.active_block_id);

  const { data, error } = await supabase
    .from("mind_logs")
    .update(closesRunning ? { entries: updatedEntries, active_block_id: null, timer_started_at: null } : { entries: updatedEntries })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

export async function startMindTimer(date: string, blockId: string): Promise<MindDailyLog> {
  const { data, error } = await supabase
    .from("mind_logs")
    .update({
      active_block_id: blockId,
      timer_started_at: new Date().toISOString(),
    })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

export async function stopMindTimer(date: string): Promise<MindDailyLog> {
  // The minutes worked are kept (16 Nov 2026): they go onto the running block's entry, which stays
  // pending so it can still be marked done. Before, stopping simply threw them away.
  const log = await fetchMindLog(date);
  const started = log.timer_started_at ? Date.parse(log.timer_started_at) : NaN;
  const elapsed = Number.isFinite(started) ? Math.max(0, Math.min(600, Math.round((Date.now() - started) / 60000))) : 0;
  const entries = log.active_block_id && elapsed > 0
    ? log.entries.map((e) => (e.blockId === log.active_block_id && e.status === "pending" ? { ...e, actualMinutes: (e.actualMinutes ?? 0) + elapsed } : e))
    : log.entries;
  const { data, error } = await supabase
    .from("mind_logs")
    .update({
      entries,
      active_block_id: null,
      timer_started_at: null,
    })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

export async function toggleMinimumWinMode(date: string): Promise<MindDailyLog> {
  const log = await fetchMindLog(date);

  const { data, error } = await supabase
    .from("mind_logs")
    .update({ minimum_win_mode: !log.minimum_win_mode })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as MindDailyLog;
}

// ============ USER PROFILE ============

export async function getUserProfile(): Promise<UserProfile> {
  const { data, error } = await supabase
    .from("user_profiles")
    .select("*")
    .eq("id", "default-user")
    .maybeSingle();

  if (error) throw error;

  if (data) return data as UserProfile;

  const defaultProfile: UserProfile = {
    id: "default-user",
    weight_kg: 151,
    height_cm: 183,
    age: 25,
    sex: "male",
    activity_level: "light",
    deficit_target: 1500,
    has_asthma: false,
    last_insight_date: null,
    weekly_insight_count: 0,
    insight_week_start: null,
    tonight_lock_time: "20:00",
    tonight_lock_enabled: true,
    last_tonight_lock_date: null,
    safe_meals: [],
    walk_presets: [],
    updated_at: new Date().toISOString(),
  };

  const { data: inserted, error: insertError } = await supabase
    .from("user_profiles")
    .insert(defaultProfile)
    .select()
    .single();

  if (insertError) throw insertError;
  return inserted as UserProfile;
}

export async function updateUserProfile(update: UpdateUserProfile): Promise<UserProfile> {
  const { data, error } = await supabase
    .from("user_profiles")
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq("id", "default-user")
    .select()
    .single();
  if (!error) await refreshTodaySnapshot();

  if (error) {
    // If migration 0002 hasn't run yet, the new optional columns don't exist
    // (42703). Retry without them so the rest of Settings still saves rather
    // than failing the whole form.
    if ((error as { code?: string }).code === "42703") {
      const { goal_weight_kg, protein_floor_g, sprint_start_date, ...rest } = update;
      void goal_weight_kg;
      void protein_floor_g;
      void sprint_start_date;
      const retry = await supabase
        .from("user_profiles")
        .update({ ...rest, updated_at: new Date().toISOString() })
        .eq("id", "default-user")
        .select()
        .single();
      if (retry.error) throw retry.error;
      return retry.data as UserProfile;
    }
    throw error;
  }
  return data as UserProfile;
}

// ============ NUTRITION ============

export async function getOrCreateNutritionSummary(date: string): Promise<DailyNutritionSummary> {
  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .select("*")
    .eq("date", date)
    .maybeSingle();

  if (error) throw error;

  if (data) return data as DailyNutritionSummary;

  const profile = await getUserProfile();
  // TDEE tracks the real body, not a stale profile number: use an EMA of the
  // last few weeks of logged weights, falling back to the profile weight when
  // nothing is logged yet. Computed once per day, then frozen into the snapshot.
  const recentWeights = await getWeightHistory(28);
  const emaWeight = calculateWeightEMA(recentWeights.map((r) => r.weight_kg));
  const weightForTDEE = emaWeight ?? profile.weight_kg;
  const bmr = calculateBMR(weightForTDEE, profile.height_cm, profile.age, profile.sex);
  const tdee = calculateTDEE(bmr, profile.activity_level);

  const newSummary: DailyNutritionSummary = {
    id: crypto.randomUUID(),
    date,
    tdee_snapshot: tdee,
    deficit_target_snapshot: profile.deficit_target,
    exertions: [],
  };

  const { data: inserted, error: insertError } = await supabase
    .from("daily_nutrition_summaries")
    .insert(newSummary)
    .select()
    .single();

  if (insertError) {
    // A concurrent first-load (e.g. dashboard + tonight-lock) may have inserted
    // this date already (unique violation). Re-read the winning row rather than
    // surfacing a transient error; the frozen snapshot stays intact.
    if ((insertError as { code?: string }).code === "23505") {
      const { data: existing } = await supabase
        .from("daily_nutrition_summaries")
        .select("*")
        .eq("date", date)
        .single();
      if (existing) return existing as DailyNutritionSummary;
    }
    throw insertError;
  }
  return inserted as DailyNutritionSummary;
}

async function fetchNutritionSummary(date: string): Promise<DailyNutritionSummary> {
  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .select("*")
    .eq("date", date)
    .single();

  if (error) throw error;
  return data as DailyNutritionSummary;
}

export async function getNutritionSummaries(days: number): Promise<DailyNutritionSummary[]> {
  const startDateStr = localDaysAgo(days);

  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .select("*")
    .gte("date", startDateStr)
    .order("date", { ascending: false });

  if (error) throw error;
  return (data ?? []) as DailyNutritionSummary[];
}

export async function addExertion(date: string, exertion: InsertExertion): Promise<DailyNutritionSummary> {
  const summary = await fetchNutritionSummary(date);

  const newExertion: ExertionEntry = {
    id: crypto.randomUUID(),
    label: exertion.label,
    calories: exertion.calories,
    durationMin: exertion.durationMin,
    loggedAt: new Date().toISOString(),
  };

  const updatedExertions = [...summary.exertions, newExertion];

  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .update({ exertions: updatedExertions })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyNutritionSummary;
}

export async function updateExertion(date: string, exertionId: string, exertion: InsertExertion): Promise<DailyNutritionSummary> {
  const summary = await fetchNutritionSummary(date);

  const updatedExertions = summary.exertions.map((e) =>
    e.id === exertionId
      ? { ...e, label: exertion.label, calories: exertion.calories, durationMin: exertion.durationMin }
      : e
  );

  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .update({ exertions: updatedExertions })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyNutritionSummary;
}

export async function deleteExertion(date: string, exertionId: string): Promise<DailyNutritionSummary> {
  const summary = await fetchNutritionSummary(date);

  const updatedExertions = summary.exertions.filter((e) => e.id !== exertionId);

  const { data, error } = await supabase
    .from("daily_nutrition_summaries")
    .update({ exertions: updatedExertions })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyNutritionSummary;
}

export async function syncWorkoutExertion(date: string, label: string, calories: number, isCompleted: boolean): Promise<void> {
  // Ensure nutrition summary exists (may not if this is the first exertion of the day)
  const summary = await getOrCreateNutritionSummary(date);

  const existingIndex = summary.exertions.findIndex((e) => e.label === label);

  let updatedExertions: ExertionEntry[];

  if (isCompleted) {
    if (existingIndex >= 0) {
      updatedExertions = summary.exertions.map((e) =>
        e.label === label ? { ...e, calories } : e
      );
    } else {
      updatedExertions = [
        ...summary.exertions,
        {
          id: crypto.randomUUID(),
          label,
          calories,
          loggedAt: new Date().toISOString(),
        },
      ];
    }
  } else {
    updatedExertions = summary.exertions.filter((e) => e.label !== label);
  }

  const { error } = await supabase
    .from("daily_nutrition_summaries")
    .update({ exertions: updatedExertions })
    .eq("date", date);

  if (error) throw error;
}

export async function syncStepsExertion(date: string, steps: number): Promise<void> {
  const calories = Math.round(steps * CALORIES_PER_STEP);
  const label = "Steps";

  // Ensure nutrition summary exists
  const summary = await getOrCreateNutritionSummary(date);

  const existingIndex = summary.exertions.findIndex((e) => e.label === label);

  let updatedExertions: ExertionEntry[];

  if (calories > 0) {
    if (existingIndex >= 0) {
      updatedExertions = summary.exertions.map((e) =>
        e.label === label ? { ...e, calories } : e
      );
    } else {
      updatedExertions = [
        ...summary.exertions,
        {
          id: crypto.randomUUID(),
          label,
          calories,
          loggedAt: new Date().toISOString(),
        },
      ];
    }
  } else {
    updatedExertions = summary.exertions.filter((e) => e.label !== label);
  }

  const { error } = await supabase
    .from("daily_nutrition_summaries")
    .update({ exertions: updatedExertions })
    .eq("date", date);

  if (error) throw error;
}

// ============ WEIGHT TRACKING ============

export async function logWeight(date: string, weightKg: number): Promise<DailyLog> {
  // Ensure the day's row exists — Progress/Settings don't call getOrCreateDailyLog,
  // so an UPDATE alone would match 0 rows and throw when logging weight there.
  await getOrCreateDailyLog(date);
  const { data, error } = await supabase
    .from("daily_logs")
    .update({ weight_kg: weightKg })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  // The latest weigh-in is also the profile's weight (16 Nov 2026), so the protein floor and today's
  // maintenance follow the real body instead of whatever was typed into Settings months ago.
  if (date >= localDateStr()) {
    const p = await supabase.from("user_profiles").update({ weight_kg: Math.round(weightKg), updated_at: new Date().toISOString() }).eq("id", "default-user");
    if (p.error) throw p.error;
    await refreshTodaySnapshot();
  }
  return data as DailyLog;
}

/**
 * Today's maintenance and deficit are frozen into a snapshot the first time the day is opened. If the
 * profile changes before anything is eaten (the real weight entered, a new deficit), that snapshot is
 * recomputed, so the day is not judged against numbers that were already known to be wrong.
 */
async function refreshTodaySnapshot(): Promise<void> {
  const today = localDateStr();
  const log = await supabase.from("daily_logs").select("meals").eq("date", today).maybeSingle();
  if (log.error) throw log.error;
  if ((log.data?.meals ?? []).length > 0) return;
  const existing = await supabase.from("daily_nutrition_summaries").select("id").eq("date", today).maybeSingle();
  if (existing.error) throw existing.error;
  if (!existing.data) return;
  const profile = await getUserProfile();
  const recentWeights = await getWeightHistory(28);
  const weightForTDEE = calculateWeightEMA(recentWeights.map((r) => r.weight_kg)) ?? profile.weight_kg;
  const tdee = calculateTDEE(calculateBMR(weightForTDEE, profile.height_cm, profile.age, profile.sex), profile.activity_level);
  const upd = await supabase.from("daily_nutrition_summaries").update({ tdee_snapshot: tdee, deficit_target_snapshot: profile.deficit_target }).eq("date", today);
  if (upd.error) throw upd.error;
}

export async function getWeightHistory(days: number): Promise<{ date: string; weight_kg: number }[]> {
  const startDateStr = localDaysAgo(days);

  const { data, error } = await supabase
    .from("daily_logs")
    .select("date, weight_kg")
    .gte("date", startDateStr)
    .not("weight_kg", "is", null)
    .order("date", { ascending: true });

  if (error) throw error;
  return (data ?? []) as { date: string; weight_kg: number }[];
}

export async function getDailyLogsHistory(days: number): Promise<DailyLog[]> {
  const startDateStr = localDaysAgo(days);

  const { data, error } = await supabase
    .from("daily_logs")
    .select("*")
    .gte("date", startDateStr)
    .order("date", { ascending: false });

  if (error) throw error;
  return (data ?? []) as DailyLog[];
}

// ============ INSIGHTS ============

function getWeekStart(dateStr: string): string {
  return mondayOf(dateStr);
}

async function shouldShowInsight(profile: UserProfile, today: string): Promise<boolean> {
  if (profile.last_insight_date === today) return false;

  const currentWeekStart = getWeekStart(today);

  if (profile.insight_week_start !== currentWeekStart) {
    return Math.random() < 0.4;
  }

  if (profile.weekly_insight_count >= 4) return false;

  return Math.random() < 0.4;
}

// Generate insight text only — NO side effects. Call markInsightShown separately.
export async function generateInsight(today: string): Promise<{ message: string; action: string; actionLabel: string } | null> {
  const profile = await getUserProfile();

  const canShow = await shouldShowInsight(profile, today);
  if (!canShow) return null;

  const logs = await getDailyLogsHistory(14);

  if (logs.length < 3) return null;

  const walkDayLogs = logs.filter((l) => l.morning_walk_completed || l.evening_walk_completed);
  const noWalkDayLogs = logs.filter((l) => !l.morning_walk_completed && !l.evening_walk_completed);

  const avgCaloriesWalkDays = walkDayLogs.length > 0
    ? Math.round(walkDayLogs.reduce((sum, l) => sum + l.meals.reduce((s, m) => s + m.calories, 0), 0) / walkDayLogs.length)
    : 0;
  const avgCaloriesNoWalkDays = noWalkDayLogs.length > 0
    ? Math.round(noWalkDayLogs.reduce((sum, l) => sum + l.meals.reduce((s, m) => s + m.calories, 0), 0) / noWalkDayLogs.length)
    : 0;

  const eveningOvereatingDays = logs.filter((l) => {
    const eveningMeals = l.meals.filter((m) => {
      const hour = localClock(new Date(m.loggedAt)).hour;
      return hour >= 20;
    });
    const eveningCalories = eveningMeals.reduce((s, m) => s + m.calories, 0);
    return eveningCalories > 200;
  });

  const daysHitting10k = logs.filter((l) => l.steps >= 10000);
  const stepConsistency = logs.length > 0 ? daysHitting10k.length / logs.length : 0;

  const mealTimeCalories: Record<string, { total: number; count: number }> = {};
  for (const log of logs) {
    for (const meal of log.meals) {
      const hour = localClock(new Date(meal.loggedAt)).hour;
      const timeSlot = `${hour}:00`;
      if (!mealTimeCalories[timeSlot]) {
        mealTimeCalories[timeSlot] = { total: 0, count: 0 };
      }
      mealTimeCalories[timeSlot].total += meal.calories;
      mealTimeCalories[timeSlot].count += 1;
    }
  }

  let highestCalorieTime = "";
  let highestAvgCalories = 0;
  for (const [time, data] of Object.entries(mealTimeCalories)) {
    const avg = data.total / data.count;
    if (avg > highestAvgCalories) {
      highestAvgCalories = avg;
      highestCalorieTime = time;
    }
  }

  const insights: { message: string; action: string; actionLabel: string }[] = [];

  if (walkDayLogs.length > 0 && noWalkDayLogs.length > 0 && avgCaloriesWalkDays > avgCaloriesNoWalkDays + 200) {
    insights.push({
      message: `On walk days, you eat ~${avgCaloriesWalkDays - avgCaloriesNoWalkDays} more calories than rest days. The walks help, but watch the compensation eating.`,
      action: "view-nutrition",
      actionLabel: "View Nutrition",
    });
  }

  if (eveningOvereatingDays.length > logs.length * 0.4) {
    insights.push({
      message: `You ate more than 200 calories after 8 PM on ${eveningOvereatingDays.length} of the last ${logs.length} days. Late eating is your biggest leak.`,
      action: "tonight-lock",
      actionLabel: "Set Tonight Lock",
    });
  }

  if (highestCalorieTime) {
    insights.push({
      message: `Your highest calorie meals tend to happen around ${highestCalorieTime}. Plan your heaviest meal for when you're most disciplined instead.`,
      action: "view-meals",
      actionLabel: "View Meals",
    });
  }

  if (stepConsistency < 0.5) {
    insights.push({
      message: `Only ${Math.round(stepConsistency * 100)}% of the last ${logs.length} days hit 10K steps. Consistency matters more than big days.`,
      action: "view-steps",
      actionLabel: "View Steps",
    });
  }

  if (insights.length === 0) return null;

  return insights[Math.floor(Math.random() * insights.length)];
}

// Separate mutation to mark insight as shown — called from the UI, not from the query
export async function markInsightShown(today: string): Promise<void> {
  const profile = await getUserProfile();
  const currentWeekStart = getWeekStart(today);

  const update: Record<string, unknown> = {
    last_insight_date: today,
    weekly_insight_count: (profile.weekly_insight_count || 0) + 1,
    updated_at: new Date().toISOString(),
  };

  if (profile.insight_week_start !== currentWeekStart) {
    update.weekly_insight_count = 1;
    update.insight_week_start = currentWeekStart;
  }

  const { error } = await supabase
    .from("user_profiles")
    .update(update)
    .eq("id", "default-user");
  if (error) throw error; // load-bearing: silent failure double-shows insights
}

export async function dismissInsight(today: string): Promise<void> {
  const { error } = await supabase
    .from("user_profiles")
    .update({
      last_insight_date: today,
      updated_at: new Date().toISOString(),
    })
    .eq("id", "default-user");

  if (error) throw error;
}

// ============ TONIGHT LOCK ============

export async function getTonightLockStatus(today: string): Promise<{
  shouldShow: boolean;
  remainingCalories: number;
  deficitStatus: string;
  isOnTrack: boolean;
}> {
  const profile = await getUserProfile();

  if (!profile.tonight_lock_enabled) {
    return { shouldShow: false, remainingCalories: 0, deficitStatus: "disabled", isOnTrack: true };
  }

  const [lockHour, lockMinute] = profile.tonight_lock_time.split(":").map(Number);
  const { hour: currentHour, minute: currentMinute } = localClock();

  const isPastLockTime = currentHour > lockHour || (currentHour === lockHour && currentMinute >= lockMinute);
  const alreadyShownToday = profile.last_tonight_lock_date === today;

  const shouldShow = isPastLockTime && !alreadyShownToday;

  const log = await getOrCreateDailyLog(today);
  const summary = await getOrCreateNutritionSummary(today);

  const totalCaloriesEaten = log.meals.reduce((sum, m) => sum + m.calories, 0);
  // Activity is already inside TDEE, so exertion is NOT added back to the budget
  // or the deficit. Budget = maintenance - target deficit; net deficit = maintenance - eaten.
  const budget = summary.tdee_snapshot - summary.deficit_target_snapshot;
  const remainingCalories = budget - totalCaloriesEaten;

  const netDeficit = summary.tdee_snapshot - totalCaloriesEaten;
  const isOnTrack = netDeficit >= summary.deficit_target_snapshot;

  let deficitStatus: string;
  if (isOnTrack) {
    deficitStatus = `On track. ${Math.round(netDeficit)} cal deficit (target: ${summary.deficit_target_snapshot}).`;
  } else {
    deficitStatus = `Off track. ${Math.round(netDeficit)} cal deficit (target: ${summary.deficit_target_snapshot}).`;
  }

  return { shouldShow, remainingCalories, deficitStatus, isOnTrack };
}

export async function markTonightLockShown(today: string): Promise<void> {
  const { error } = await supabase
    .from("user_profiles")
    .update({
      last_tonight_lock_date: today,
      updated_at: new Date().toISOString(),
    })
    .eq("id", "default-user");

  if (error) throw error;
}

export async function logSafeMeal(date: string, name: string, calories: number): Promise<DailyLog> {
  return addMeal(date, { name, calories, source: "manual" });
}

export async function logWalkPreset(date: string, name: string, calories: number): Promise<void> {
  await addExertion(date, { label: name, calories });
}

// ============ EXERCISE SET LOGGING (progressive overload) ============

export interface ExerciseSession {
  date: string;
  sets: SetEntry[];
}

/** Write one set into today's per-exercise log and re-derive completion.
 *  Requires the exercise_logs JSONB column (see supabase/migrations). */
export async function upsertSet(
  date: string,
  exerciseName: string,
  setIndex: number,
  entry: SetEntry,
  /** Today's prescribed sets (deload-adjusted). The exercise counts as done only when this many are done. */
  requiredSets?: number | null,
  /** The plan on screen when the set was saved. A caller that does not say (an app cached from before the
   *  switch, which only ever shows the home plan) leaves a chosen day alone and makes an unchosen one home. */
  place?: Place | null
): Promise<DailyLog> {
  const log = await fetchDailyLog(date);

  const logs: Record<string, SetEntry[]> = { ...(log.exercise_logs ?? {}) };
  const sets = [...(logs[exerciseName] ?? [])];
  sets[setIndex] = entry;
  logs[exerciseName] = sets;

  // Completion is derived: an exercise is done when every prescribed set is done (one ticked set of
  // four is not the exercise). A caller that does not say how many sets (an older cached app) keeps the
  // old rule, any set.
  const doneCount = sets.filter((s) => s && s.done).length;
  const need = typeof requiredSets === "number" && Number.isInteger(requiredSets) && requiredSets > 0 ? requiredSets : 1;
  const anyDone = doneCount >= need;
  let completed = log.completed_exercises;
  if (anyDone && !completed.includes(exerciseName)) {
    completed = [...completed, exerciseName];
  } else if (!anyDone && completed.includes(exerciseName)) {
    completed = completed.filter((e) => e !== exerciseName);
  }

  // A set fixes its day to the plan it was saved from, so a trained day always has a place of its own and
  // a later change of the switch never moves it. The place is the caller's, never guessed from the profile:
  // a guess could file a home lift under the gym.
  const stamp = place === "home" || place === "gym" ? { place } : log.place == null ? { place: "home" as Place } : {};

  const { data, error } = await supabase
    .from("daily_logs")
    .update({ exercise_logs: logs, completed_exercises: completed, ...stamp })
    .eq("date", date)
    .select()
    .single();

  if (error) throw error;
  return data as DailyLog;
}

/** Home or gym for one day, from the switch on the Workout page. The choice is also kept as the place
 *  the next unchosen day opens in. The day's sets are untouched: each plan's lifts keep their own logs. */
export async function setWorkoutPlace(date: string, place: Place): Promise<DailyLog> {
  await getOrCreateDailyLog(date);
  const { data, error } = await supabase.from("daily_logs").update({ place }).eq("date", date).select().single();
  if (error) throw error;
  await getUserProfile(); // makes the profile row on a first run
  const p = await supabase.from("user_profiles").update({ training_place: place, updated_at: new Date().toISOString() }).eq("id", "default-user");
  if (p.error) throw p.error;
  return data as DailyLog;
}

/** How hard a set felt (src/lib/effort.ts), merged into the set as it is stored now. Only a set still ticked
 *  done takes it: a tick that failed to save is never ticked here by its effort. Nothing else changes. */
export async function rateSet(date: string, exerciseName: string, setIndex: number, rpe: number): Promise<DailyLog> {
  const log = await fetchDailyLog(date);
  const current = log.exercise_logs?.[exerciseName]?.[setIndex];
  if (!current?.done) return log;
  const sets = [...(log.exercise_logs?.[exerciseName] ?? [])];
  sets[setIndex] = { ...current, rpe };
  const { data, error } = await supabase
    .from("daily_logs")
    .update({ exercise_logs: { ...(log.exercise_logs ?? {}), [exerciseName]: sets } })
    .eq("date", date)
    .select()
    .single();
  if (error) throw error;
  return data as DailyLog;
}

/** Recent sessions that logged this exercise, newest first.
 *  Degrades to [] if the exercise_logs column does not exist yet. */
export async function getExerciseHistory(exerciseName: string, days = 90): Promise<ExerciseSession[]> {
  const startDateStr = localDaysAgo(days);

  const { data, error } = await supabase
    .from("daily_logs")
    .select("date, exercise_logs")
    .gte("date", startDateStr)
    .order("date", { ascending: false });

  if (error) {
    // Only swallow "column does not exist" (pre-migration). Surface everything
    // else so real DB/network/permission failures are not hidden.
    const code = (error as { code?: string }).code;
    const msg = (error as { message?: string }).message ?? "";
    if (code === "42703" || /exercise_logs/.test(msg)) return [];
    throw error;
  }

  const sessions: ExerciseSession[] = [];
  for (const row of (data ?? []) as { date: string; exercise_logs?: Record<string, SetEntry[]> }[]) {
    const sets = row.exercise_logs?.[exerciseName];
    if (sets && sets.length > 0 && sets.some((s) => s && (s.reps != null || s.load != null))) {
      sessions.push({ date: row.date, sets });
    }
  }
  return sessions;
}

// ============ ART BENCHMARKS (Day-0/45/90) ============

/** All benchmark captures. Degrades to [] before the art_benchmarks table
 *  exists (migration 0002), so the rest of the Mind page still renders. */
export async function getBenchmarks(): Promise<ArtBenchmark[]> {
  const { data, error } = await supabase
    .from("art_benchmarks")
    .select("*")
    .order("checkpoint", { ascending: true });

  if (error) {
    const code = (error as { code?: string }).code;
    const msg = (error as { message?: string }).message ?? "";
    if (code === "42P01" || /art_benchmarks/.test(msg)) return [];
    throw error;
  }
  return (data ?? []) as ArtBenchmark[];
}

/** Capture (or replace) the artefact for one checkpoint + prompt. */
export async function upsertBenchmark(
  checkpoint: number,
  promptId: string,
  artefactUrl: string,
  note: string,
  takenOn: string
): Promise<ArtBenchmark> {
  // Atomic upsert keyed by the (checkpoint, prompt_id) unique index — no
  // select-then-insert race and no orphaned second insert under double capture.
  const { data, error } = await supabase
    .from("art_benchmarks")
    .upsert(
      { checkpoint, prompt_id: promptId, artefact_url: artefactUrl, note, taken_on: takenOn },
      { onConflict: "checkpoint,prompt_id" }
    )
    .select()
    .single();
  if (error) throw error;
  return data as ArtBenchmark;
}

// ============ PUSH SUBSCRIPTIONS ============
// Were written from the browser straight to Supabase; now through the server like everything else.

export async function savePushSubscription(endpoint: string, keysP256dh: string, keysAuth: string): Promise<void> {
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 2000) throw new Error("Not a push endpoint.");
  if (!/^[A-Za-z0-9_-]{40,200}={0,2}$/.test(keysP256dh) || !/^[A-Za-z0-9_-]{10,60}={0,2}$/.test(keysAuth)) throw new Error("Not a push subscription.");
  const { error } = await supabase.from("push_subscriptions").upsert(
    { id: crypto.randomUUID(), endpoint, keys_p256dh: keysP256dh, keys_auth: keysAuth, created_at: new Date().toISOString() },
    { onConflict: "endpoint" },
  );
  if (error) throw error;
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
  if (error) throw error;
}
