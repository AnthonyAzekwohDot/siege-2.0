"use client";

// How hard the set just ticked felt: three answers in the rest bar, one tap, or none. Saved on the set itself
// (its RPE) in the same queue as the tick, so it lands after it; the question stays until the save has
// landed, and says so if it did not.

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRateSet } from "@/hooks/use-queries";
import { EFFORTS, type EffortKey } from "@/lib/effort";
import type { DailyLog } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface EffortTarget {
  date: string;
  name: string;
  index: number;
}

const HINT: Record<EffortKey, string> = { easy: "3+ left", hard: "1 to 2 left", max: "none left" };

export function EffortChips({ target, onDone }: { target: EffortTarget; onDone: () => void }) {
  const queryClient = useQueryClient();
  const rateSet = useRateSet(target.date);
  const [chosen, setChosen] = React.useState<EffortKey | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    setChosen(null);
    setFailed(false);
  }, [target.date, target.name, target.index]);

  const rate = (key: EffortKey, rpe: number) => {
    const fresh = queryClient.getQueryData<DailyLog>(["daily-log", target.date])?.exercise_logs?.[target.name]?.[target.index];
    // Only a set still ticked done takes an effort; one un-ticked since has nothing to rate.
    if (!fresh?.done) return onDone();
    setChosen(key);
    setFailed(false);
    rateSet.mutate({
      exerciseName: target.name,
      setIndex: target.index,
      rpe,
      onSaved: onDone,
      onFailed: () => {
        setChosen(null);
        setFailed(true);
      },
    });
  };

  return (
    <div className="mt-2">
      <p className="mb-1 text-[11px] opacity-70" role={failed ? "alert" : undefined}>
        {failed ? "That did not save. Tap it again." : `How hard was set ${target.index + 1}?`}
      </p>
      <div role="group" aria-label={`How hard was set ${target.index + 1} of ${target.name}?`} className="grid grid-cols-3 gap-1.5">
        {EFFORTS.map((e) => (
          <button
            key={e.key}
            type="button"
            onClick={() => rate(e.key, e.rpe)}
            aria-pressed={chosen === e.key}
            aria-label={`${e.label}, ${e.meaning}`}
            className={cn(
              "flex h-11 flex-col items-center justify-center rounded-xl text-[13px] font-semibold leading-none transition-colors",
              chosen === e.key ? "bg-[hsl(var(--background))] text-[hsl(var(--foreground))]" : "bg-white/12 active:bg-white/25",
            )}
          >
            {e.label}
            <span className="mt-1 text-[10px] font-medium opacity-70">{HINT[e.key]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
