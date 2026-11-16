"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as queries from "@/lib/queries";

interface State {
  enabled: boolean;
  capCents: number;
  spentMicros: number;
  configured: boolean;
}

const money = (micros: number) => `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;

/** The coach: on or off, and what it may spend in a month. */
export function CoachCard() {
  const [state, setState] = useState<State | null>(null);
  const [cap, setCap] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/coach", { headers: { "x-tz": Intl.DateTimeFormat().resolvedOptions().timeZone }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { state: State } | null) => {
        if (!j) return;
        setState(j.state);
        setCap(String(j.state.capCents / 100));
      });
  }, []);

  const save = async (enabled: boolean) => {
    const dollars = Math.max(0, Math.min(1000, Number(cap) || 0));
    await queries.updateUserProfile({ coach_enabled: enabled, coach_cap_cents: Math.round(dollars * 100) });
    setState((s) => (s ? { ...s, enabled, capCents: Math.round(dollars * 100) } : s));
    setSaved("Saved.");
  };

  if (!state) return null;
  return (
    <section className="glass-card p-5" aria-labelledby="coach-settings-h">
      <h3 id="coach-settings-h" className="text-sm font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] mb-1">
        Coach
      </h3>
      <p className="text-xs text-[hsl(var(--muted-foreground))] mb-3 leading-relaxed">
        Claude, through the Claude API. When you ask, it reads your plan, sets, food, weigh-ins and art practice. {state.configured ? "" : "Not connected yet."}
      </p>
      <label className="flex items-center justify-between py-3 border-b border-[hsl(var(--border))]">
        <span className="text-sm font-medium">Coach on</span>
        <input type="checkbox" className="h-6 w-6 accent-[hsl(var(--primary))]" checked={state.enabled} onChange={(e) => void save(e.target.checked)} aria-label="Coach on" />
      </label>
      <label className="flex items-center justify-between py-3">
        <span className="text-sm font-medium">Monthly limit ($)</span>
        <Input type="number" min={0} max={1000} step={1} value={cap} onChange={(e) => setCap(e.target.value)} className="w-[120px] text-right" />
      </label>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">This month {money(state.spentMicros)} of {money(state.capCents * 10_000)}. A question costs a few cents.</p>
      <Button type="button" variant="outline" className="w-full mt-3" onClick={() => void save(state.enabled)}>
        Save limit
      </Button>
      {saved && <p className="text-xs text-[hsl(var(--chart-3))] mt-2">{saved}</p>}
    </section>
  );
}
