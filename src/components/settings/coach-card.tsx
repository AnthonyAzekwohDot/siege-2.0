"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as queries from "@/lib/queries";
import { VOICE_KEY } from "@/components/voice/voice-coach";
import { DEFAULT_VOICE, isVoice, VOICES, type Voice } from "@/lib/voice/voices";
import { VoicePlayer } from "@/lib/voice/player";

const SAMPLE = "Set 2 of 4. 15 kilos, 12 reps. Go.";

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
  const [voice, setVoice] = useState<Voice>(DEFAULT_VOICE);
  const [hearing, setHearing] = useState<string | null>(null);

  useEffect(() => {
    try {
      const v = localStorage.getItem(VOICE_KEY);
      if (isVoice(v)) setVoice(v);
    } catch {
      /* the default voice */
    }
  }, []);

  const chooseVoice = (v: Voice) => {
    setVoice(v);
    try {
      localStorage.setItem(VOICE_KEY, v);
    } catch {
      /* this visit only */
    }
  };

  // A sample in the chosen voice, through the coach's own player: unlocked inside the tap, as iPhones require.
  const hear = async () => {
    const player = new VoicePlayer();
    const unlocking = player.unlock();
    setHearing("Fetching the sample.");
    const res = await fetch("/api/voice/say", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: SAMPLE, voice }) }).catch(() => null);
    await unlocking;
    if (!res?.ok) {
      const j = (await res?.json().catch(() => null)) as { reason?: string } | null;
      setHearing(j?.reason === "no-credits" ? "The OpenAI account has no credits, so the coach uses the iPhone's own voice for now." : "The natural voice did not answer. The coach uses the iPhone's own voice meanwhile.");
      return;
    }
    const outcome = await player.playClip(await res.blob(), 4000);
    setHearing(outcome === "ended" ? null : "The sample could not play. Check the volume.");
  };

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
      <div className="mt-4 border-t border-[hsl(var(--border))] pt-3">
        <label className="flex items-center justify-between gap-3 py-1">
          <span className="text-sm font-medium">Voice during workouts</span>
          <select
            value={voice}
            onChange={(e) => chooseVoice(e.target.value as Voice)}
            className="h-11 rounded-xl border border-[hsl(var(--input))] bg-transparent px-3 text-sm capitalize"
            aria-label="Voice during workouts"
          >
            {VOICES.map((v) => (
              <option key={v} value={v}>
                {v.charAt(0).toUpperCase() + v.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" variant="outline" className="w-full mt-2" onClick={() => void hear()}>
          Hear it
        </Button>
        {hearing && <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2 leading-relaxed">{hearing}</p>}
        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2 leading-relaxed">
          On today&rsquo;s workout, Coach me through it talks you through each set and rest. Keep Siege open. On an iPhone it plays over your music and needs the ringer switch on.
        </p>
      </div>
    </section>
  );
}
