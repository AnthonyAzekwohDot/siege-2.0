"use client";

// The coach's review of the day, under the day's lifts. Written when the last set goes in (the voice coach
// requests it, src/components/voice/voice-coach.tsx), or on a tap here for any day with sets done. A review
// whose sets have changed since says so, and can be written again.

import * as React from "react";
import { useSessionReview } from "@/hooks/use-queries";
import { useVoiceCoach } from "@/components/voice/voice-coach";
import type { SetEntry } from "@/lib/types";

const spoken = (name: string) => name.replace(/^DB\s+/i, "");

export function SessionReviewBlock({ date, exerciseLogs }: { date: string; exerciseLogs: Record<string, SetEntry[]> }) {
  const voice = useVoiceCoach();
  const doneSets = Object.values(exerciseLogs).flat().filter((s) => s?.done).length;
  const { data } = useSessionReview(date, doneSets > 0);
  const [reason, setReason] = React.useState<string | null>(null);
  React.useEffect(() => setReason(null), [date]);
  if (doneSets === 0) return null;

  const busy = voice.reviewing === date || Boolean(data?.pending);
  const review = data?.review ?? null;
  const ask = async () => {
    setReason(null);
    const view = await voice.review(date);
    if (!view) setReason("The coach could not be reached. Try again in a minute.");
    else if (view.reason) setReason(view.reason);
  };
  const button = (label: string) => (
    <button
      type="button"
      onClick={ask}
      disabled={busy}
      className="mt-2 flex h-11 w-full items-center justify-center rounded-xl border border-[hsl(var(--input))] text-sm font-semibold active:bg-[hsl(var(--muted))] disabled:opacity-50"
    >
      {label}
    </button>
  );

  return (
    <section aria-label="Coach's review" className="rounded-lg border border-[hsl(var(--border))] p-3">
      <h3 className="text-sm font-semibold">Coach&apos;s review</h3>
      {busy && (
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]" role="status">
          Reviewing the session.
        </p>
      )}
      {review && (
        <div className="mt-1.5 space-y-2" data-testid="session-review">
          <p className="text-sm leading-snug">{review.verdict}</p>
          {review.lifts.length > 0 && (
            <ul className="space-y-1.5">
              {review.lifts.map((l) => (
                <li key={l.name} className="text-[13px] leading-snug">
                  <span className="font-semibold">{spoken(l.name)}.</span> {l.call}
                </li>
              ))}
            </ul>
          )}
          {review.nextTime.length > 0 && (
            <div>
              <p className="text-xs font-semibold">Next time</p>
              <ol className="mt-0.5 list-decimal space-y-1 pl-5 text-[13px] leading-snug">
                {review.nextTime.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
      {review && data?.stale && !busy && (
        <>
          <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">Your sets have changed since this review.</p>
          {button("Review again")}
        </>
      )}
      {!review && !busy && (
        <>
          <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
            The coach reviews the session when the last set goes in: every set against the plan and last time, and how hard each felt.
          </p>
          {button("Review this session")}
        </>
      )}
      {reason && !busy && <p className="mt-1.5 text-xs text-[hsl(var(--muted-foreground))]">{reason}</p>}
    </section>
  );
}
