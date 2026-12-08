// What the voice coach says, built from the numbers on his screen. Pure functions: the session decides when.
// Captions show these words too, so they follow the house rules: British English, no dashes.

export interface SetPlan {
  load: number | null;
  reps: number | null;
  done: boolean;
}

/** One exercise as the workout card shows it right now. */
export interface ExercisePlan {
  name: string;
  reps: string; // the programme's prescription, "8-12" or "10/leg"
  repRange: [number, number] | null;
  bodyweight: boolean;
  last: string | null; // the card's own summary of the last session, "4×10\u201312 @ 15kg"
  levelUp: boolean;
  sets: SetPlan[];
}

export const REST_SECONDS = 90;
export const TEN_SECONDS = "Ten seconds.";
export const MORE_REST = "30 more seconds.";
export const RECORD = "That's a record.";

/** "Lower A · Quads + Hams" said aloud: "Lower A, quads and hams". */
export const spokenFocus = (focus: string) =>
  focus
    .split(/\s*·\s*/)
    .map((part, i) => (i === 0 ? part : part.toLowerCase()))
    .join(", ")
    .replace(/\s*\+\s*/g, " and ");

/** "DB Romanian Deadlift" said aloud: "Romanian deadlift". */
export const spokenName = (name: string) => {
  const t = name.replace(/^DB\s+/i, "").replace(/\bDB\s+/gi, "dumbbell ").replace(/-/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
};

/** The card's "4×10\u201312 @ 15kg" said aloud: "4 sets of 10 to 12 at 15 kilos". */
export const spokenLast = (last: string) =>
  last
    .replace(/×/g, " sets of ")
    .replace(/[\u2013\u2014-]/g, " to ")
    .replace(/\s*@\s*/g, " at ")
    .replace(/(\d)\s*kg\b/gi, "$1 kilos")
    .replace(/\s+/g, " ")
    .trim();

const kilos = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} kilos`;
const each = (reps: string) => (/\/\s*leg/i.test(reps) ? " each leg" : /\/\s*side/i.test(reps) ? " each side" : "");

export const openerLine = (focus: string, exercises: number) => `${spokenFocus(focus)}. ${exercises} exercise${exercises === 1 ? "" : "s"}.`;

/** Said as an exercise begins when the coach has written no line for it. */
export const introLine = (ex: ExercisePlan) =>
  `${spokenName(ex.name)}. ${ex.sets.length} set${ex.sets.length === 1 ? "" : "s"}${ex.last ? `. Last time, ${spokenLast(ex.last)}` : ""}.`;

/** "Set 2 of 4. 15 kilos, 12 reps. Go." The first set of an exercise waits for him: "When you're ready." */
export function setCall(ex: ExercisePlan, index: number, first: boolean): string {
  const total = ex.sets.length;
  const s = ex.sets[index] ?? { load: null, reps: null, done: false };
  const which = total > 1 && index === total - 1 ? "Last set." : `Set ${index + 1} of ${total}.`;
  const reps = s.reps != null && s.reps > 0 ? `${s.reps} reps${each(ex.reps)}` : `${ex.reps.replace(/\/\s*(leg|side)/i, "")} reps${each(ex.reps)}`;
  const what = ex.bodyweight || s.load == null ? reps : `${kilos(s.load)}, ${reps}`;
  return `${which} ${what}. ${first ? "When you're ready." : "Go."}`;
}

export const restLine = (seconds = REST_SECONDS) => `Rest. ${seconds} seconds.`;

const list = (items: string[]) =>
  items.length <= 1 ? items.join("") : items.length === 2 ? `${items[0]} and ${items[1]}` : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;

/** The close, from what he actually logged: sets done, and where every set reached the top of the range. */
export function wrapUpLine(focus: string, exercises: ExercisePlan[]): string {
  const sets = exercises.reduce((n, e) => n + e.sets.filter((s) => s.done).length, 0);
  const up = exercises.filter(
    (e) => !e.bodyweight && e.repRange && e.sets.length > 0 && e.sets.every((s) => s.done && (s.reps ?? 0) >= e.repRange![1]),
  );
  const next = up.length ? ` Next time, more load on ${list(up.map((e) => spokenName(e.name).toLowerCase()))}.` : "";
  return `That's ${spokenFocus(focus)} done. ${sets} set${sets === 1 ? "" : "s"}.${next}`;
}

/** A rough length for a spoken line, so a stalled clip is given up on in time. */
export const estimateMs = (text: string) => 1200 + text.split(/\s+/).length * 420;
