// How hard a set felt, tapped during the rest after it. Three answers, counted in reps left in the tank,
// stored on the set as its RPE (the field the set log already had): Easy is 3 or more reps left (RPE 7 or
// less), Hard is 1 to 2 left (RPE 8 to 9), All out is none left (RPE 10). Skipping the tap is fine: a set
// without one says "not tapped", and nothing is guessed.

export type EffortKey = "easy" | "hard" | "max";

export const EFFORTS: { key: EffortKey; label: string; rpe: number; meaning: string }[] = [
  { key: "easy", label: "Easy", rpe: 7, meaning: "3 or more reps left" },
  { key: "hard", label: "Hard", rpe: 8.5, meaning: "1 to 2 reps left" },
  { key: "max", label: "All out", rpe: 10, meaning: "no reps left" },
];

/** The answer an RPE stands for; null when the set was never rated. */
export function effortOf(rpe: number | null | undefined): EffortKey | null {
  if (rpe == null || !Number.isFinite(rpe)) return null;
  if (rpe >= 9.5) return "max";
  if (rpe >= 8) return "hard";
  return "easy";
}

/** "hard", "all out": as a sentence says it. */
export const effortWords = (k: EffortKey) => (k === "max" ? "all out" : k);
