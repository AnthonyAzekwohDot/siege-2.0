// What /api/data accepts for each function that changes data. The browser's own checks are a courtesy;
// these are the ones that hold. A function listed here gets its arguments parsed (unknown fields
// dropped); every function that takes a date first gets the date checked.
import { z } from "zod";
import { insertExertionSchema, insertMealSchema, updateUserProfileSchema } from "@/lib/types";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date is yyyy-mm-dd.");
const name = z.string().trim().min(1).max(120);

const profile = updateUserProfileSchema.extend({
  coach_enabled: z.boolean().optional(),
  coach_cap_cents: z.number().int().min(0).max(100000).optional(),
});

const set = z.object({
  set: z.number().int().min(1).max(20),
  load: z.number().min(0).max(500).nullable(),
  reps: z.number().int().min(0).max(500).nullable(),
  rpe: z.number().min(1).max(10).optional(),
  done: z.boolean(),
  ts: z.string().max(40),
});

const mindEntry = z.object({ blockId: name, blockTitle: name, category: z.string().max(40), plannedMinutes: z.number().int().min(0).max(600), description: z.string().max(500).optional() });

const SCHEMAS: Record<string, z.ZodTypeAny> = {
  updateUserProfile: z.tuple([profile]),
  addMeal: z.tuple([day, insertMealSchema]),
  logWeight: z.tuple([day, z.number().min(25).max(400)]),
  updateSteps: z.tuple([day, z.number().int().min(0).max(200_000)]),
  updateWater: z.tuple([day, z.number().int().min(0).max(30)]),
  // The set count is optional; a call that leaves it out sends null in its place.
  upsertSet: z.union([z.tuple([day, name, z.number().int().min(0).max(19), set]), z.tuple([day, name, z.number().int().min(0).max(19), set, z.number().int().min(1).max(20).nullable()])]),
  addExertion: z.tuple([day, insertExertionSchema]),
  updateExertion: z.tuple([day, z.string().max(64), insertExertionSchema]),
  logSafeMeal: z.tuple([day, name, z.number().min(1).max(5000)]),
  logWalkPreset: z.tuple([day, name, z.number().min(1).max(5000)]),
  addMindEntry: z.tuple([day, mindEntry]),
  getExerciseHistory: z.union([z.tuple([name]), z.tuple([name, z.number().int().min(1).max(3650)])]),
};

// Functions whose first argument is a date (the rest of their arguments are checked by the function).
const DATE_FIRST = new Set([
  "getOrCreateDailyLog", "deleteMeal", "toggleMorningWalk", "toggleEveningWalk", "toggleFruit", "getOrCreateMindLog",
  "updateMindEntry", "startMindTimer", "stopMindTimer", "toggleMinimumWinMode", "getOrCreateNutritionSummary",
  "deleteExertion", "syncWorkoutExertion", "syncStepsExertion", "generateInsight", "markInsightShown", "dismissInsight",
  "getTonightLockStatus", "markTonightLockShown",
]);

export type Checked = { ok: true; args: unknown[] } | { ok: false; error: string };

export function checkArgs(fn: string, args: unknown[]): Checked {
  const schema = SCHEMAS[fn];
  if (schema) {
    const r = schema.safeParse(args);
    if (!r.success) return { ok: false, error: `That ${fn === "updateUserProfile" ? "setting" : "entry"} is out of range: ${r.error.issues[0]?.message ?? "invalid"}.` };
    return { ok: true, args: r.data as unknown[] };
  }
  if (DATE_FIRST.has(fn) && !day.safeParse(args[0]).success) return { ok: false, error: "A date is yyyy-mm-dd." };
  return { ok: true, args };
}
