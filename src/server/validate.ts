// What /api/data accepts: one exact argument list for every function it may call. A function without
// an entry here cannot be called at all. Objects are parsed (unknown fields dropped) before the
// function sees them. The browser's own checks are a courtesy; these are the ones that hold.
import { z } from "zod";
import { insertExertionSchema, insertMealSchema, updateUserProfileSchema } from "@/lib/types";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date is yyyy-mm-dd.");
const id = z.string().min(1).max(64);
const name = z.string().trim().min(1).max(120);
const window = z.number().int().min(1).max(3650);
const calories = z.number().min(1).max(5000);
// A photo Siege kept itself.
const artefact = z.string().regex(/^\/api\/artefacts\/(sessions|benchmarks)\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif)$/);

const category = z.enum(["drawing", "painting", "sculpture", "writing", "reading", "admin", "documentation", "master-study", "experimentation"]);
const fundamental = z.string().regex(/^[a-z-]{2,40}$/);

const set = z.object({
  set: z.number().int().min(1).max(20),
  load: z.number().min(0).max(500).nullable(),
  reps: z.number().int().min(0).max(500).nullable(),
  rpe: z.number().min(1).max(10).optional(),
  done: z.boolean(),
  ts: z.string().max(40),
  // A field missing here is dropped without a word before the set is saved (z.object strips unknown keys).
  doneAt: z.string().datetime().optional(),
});

const mindEntry = z.object({ blockId: name, blockTitle: name, category, plannedMinutes: z.number().int().min(0).max(600), description: z.string().max(500).optional() });

// What a Mind entry may be changed to; the server keeps the rest of the entry as it was.
const mindUpdate = z
  .object({
    status: z.enum(["pending", "in_progress", "done", "partial", "skipped"]),
    actualMinutes: z.number().int().min(0).max(600),
    note: z.string().max(4000),
    rating: z.number().int().min(0).max(5), // 0: finished without a rating
    startedAt: z.string().max(40),
    completedAt: z.string().max(40),
    fundamentals: z.array(fundamental).max(20),
    stretchLevel: z.enum(["comfort", "stretch", "breakthrough"]),
    masterReference: z.string().max(300),
    artefactUrl: artefact,
  })
  .partial();

const none = z.tuple([]);
const onlyDay = z.tuple([day]);

const SCHEMAS: Record<string, z.ZodTypeAny> = {
  // Daily log
  getOrCreateDailyLog: onlyDay,
  getAllLogs: none,
  updateSteps: z.tuple([day, z.number().int().min(0).max(200_000)]),
  addMeal: z.tuple([day, insertMealSchema]),
  deleteMeal: z.tuple([day, id]),
  toggleMorningWalk: onlyDay,
  toggleEveningWalk: onlyDay,
  toggleFruit: onlyDay,
  updateWater: z.tuple([day, z.number().int().min(0).max(30)]),
  logWeight: z.tuple([day, z.number().min(25).max(400)]),
  getWeightHistory: z.tuple([window]),
  getDailyLogsHistory: z.tuple([window]),
  logSafeMeal: z.tuple([day, name, calories]),
  logWalkPreset: z.tuple([day, name, calories]),
  // The set count is optional; a call that leaves it out sends null in its place.
  // The longest list comes first: a union takes the first that fits, and a shorter one fits a longer call's start.
  upsertSet: z.union([
    z.tuple([day, name, z.number().int().min(0).max(19), set, z.number().int().min(1).max(20).nullable(), z.enum(["home", "gym"]).nullable()]),
    z.tuple([day, name, z.number().int().min(0).max(19), set, z.number().int().min(1).max(20).nullable()]),
    z.tuple([day, name, z.number().int().min(0).max(19), set]),
  ]),
  rateSet: z.tuple([day, name, z.number().int().min(0).max(19), z.number().min(1).max(10)]),
  setWorkoutPlace: z.tuple([day, z.enum(["home", "gym"])]),
  getExerciseHistory: z.union([z.tuple([name]), z.tuple([name, window])]),
  // Mind
  getOrCreateMindLog: onlyDay,
  getAllMindLogs: none,
  getMindLogsHistory: z.tuple([window]),
  addMindEntry: z.tuple([day, mindEntry]),
  updateMindEntry: z.tuple([day, id, mindUpdate]),
  startMindTimer: z.tuple([day, name]),
  stopMindTimer: onlyDay,
  toggleMinimumWinMode: onlyDay,
  getBenchmarks: none,
  upsertBenchmark: z.tuple([z.union([z.literal(0), z.literal(45), z.literal(90)]), z.string().regex(/^[a-z0-9-]{1,60}$/), artefact, z.string().max(2000), day]),
  // Profile and nutrition
  getUserProfile: none,
  updateUserProfile: z.tuple([updateUserProfileSchema]),
  getOrCreateNutritionSummary: onlyDay,
  getNutritionSummaries: z.tuple([window]),
  addExertion: z.tuple([day, insertExertionSchema]),
  updateExertion: z.tuple([day, id, insertExertionSchema]),
  deleteExertion: z.tuple([day, id]),
  syncWorkoutExertion: z.tuple([day, name, z.number().min(0).max(5000), z.boolean()]),
  syncStepsExertion: z.tuple([day, z.number().int().min(0).max(200_000)]),
  // Insight and the evening check-in
  generateInsight: onlyDay,
  markInsightShown: onlyDay,
  dismissInsight: onlyDay,
  getTonightLockStatus: onlyDay,
  markTonightLockShown: onlyDay,
  // Push
  savePushSubscription: z.tuple([z.string().max(2000).regex(/^https:\/\/[^\s]+$/), z.string().regex(/^[A-Za-z0-9_-]{40,200}={0,2}$/), z.string().regex(/^[A-Za-z0-9_-]{10,60}={0,2}$/)]),
  deletePushSubscription: z.tuple([z.string().max(2000)]),
};

export type Checked = { ok: true; args: unknown[] } | { ok: false; status: number; error: string };

/** How many arguments a function takes: the longest of its argument lists. */
const arity = (s: z.ZodTypeAny): number =>
  s instanceof z.ZodTuple ? s.items.length : s instanceof z.ZodUnion ? Math.max(...(s.options as z.ZodTypeAny[]).map(arity)) : Infinity;
const ARITY = Object.fromEntries(Object.entries(SCHEMAS).map(([k, s]) => [k, arity(s)]));

export function checkArgs(fn: string, args: unknown[]): Checked {
  const schema = SCHEMAS[fn];
  if (!schema) return { ok: false, status: 400, error: "Unknown request." };
  // Arguments past those a function takes are dropped, as JavaScript itself would: React Query hands a
  // function passed to it bare (queryFn: getUserProfile) its own context object. Those it takes are checked.
  const r = schema.safeParse(args.slice(0, ARITY[fn]));
  if (!r.success) return { ok: false, status: 400, error: `That ${fn === "updateUserProfile" ? "setting" : "entry"} is out of range: ${r.error.issues[0]?.message ?? "invalid"}.` };
  return { ok: true, args: r.data as unknown[] };
}

/** The functions /api/data serves: exactly those with an argument list above. */
export const CALLABLE = new Set(Object.keys(SCHEMAS));
