"use client";

// The voice coach: talks him through today's workout. Started by a tap on the workout card (sound and the
// screen lock need a tap), it reads the numbers the card shows, says each exercise's line as it begins,
// calls every set, counts the rest down and closes with what he logged. The rest timer lives here too, so
// it is the same timer with or without a session, and it keeps time while he is on another page or app.
// Timing is from the rest's end time, never from ticks: a phone that froze the page catches up once, with
// no backlog of lines. On an iPhone it plays over his music and needs the ringer switch on (src/lib/voice/
// player.ts says why).

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Timer, Volume2, VolumeX } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToday } from "@/hooks/use-date";
import type { ReviewView } from "@/server/coach/workout";
import { EffortChips, type EffortTarget } from "@/components/voice/effort-chips";
import {
  estimateMs,
  introLine,
  MORE_REST,
  openerLine,
  RECORD,
  REST_SECONDS,
  restLine,
  setCall,
  TEN_SECONDS,
  wrapUpLine,
  type ExercisePlan,
} from "@/lib/voice/lines";
import { VoicePlayer, type PlayOutcome } from "@/lib/voice/player";
import { DEFAULT_VOICE, isVoice, type Voice } from "@/lib/voice/voices";

export const VOICE_KEY = "siege-voice";
const LINES_KEY = (date: string) => `siege-voice-lines:${date}`;

interface Session {
  date: string;
  focus: string;
  names: string[];
}
type Status = "starting" | "running" | "reviewing" | "finished";

interface VoiceCoach {
  restEndsAt: number | null;
  skipRest(): void;
  addRest(): void;
  active: boolean;
  status: Status | null;
  caption: string | null;
  speaking: boolean;
  muted: boolean;
  note: string | null;
  start(session: Session): void;
  end(): void;
  toggleMute(): void;
  /** Each exercise the card shows, for its day. Only the session's own day feeds the session. */
  publish(date: string, plan: ExercisePlan): void;
  setDone(date: string, name: string, index: number, entry: { load: number | null; reps: number | null }, pr: boolean): void;
  setUndone(date: string, name: string, index: number): void;
  /** The set just ticked, waiting for how hard it felt (shown in the rest bar until answered or replaced). */
  effortFor: EffortTarget | null;
  clearEffort(): void;
  /** The day whose review is being written. */
  reviewing: string | null;
  /** The coach's review of a day: written once, then the stored one for the same sets. */
  review(date: string): Promise<ReviewView | null>;
}

const Ctx = React.createContext<VoiceCoach | null>(null);

export function useVoiceCoach(): VoiceCoach {
  const v = React.useContext(Ctx);
  if (!v) throw new Error("useVoiceCoach is used outside VoiceCoachProvider");
  return v;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** How long the review waits for the last set's effort tap, so the review can read it. */
const EFFORT_WAIT_MS = 15_000;
/** How long the voice coach waits for the review before it closes without it (the card still gets it). */
const REVIEW_WAIT_MS = 60_000;

function savedVoice(): Voice {
  try {
    const v = localStorage.getItem(VOICE_KEY);
    return isVoice(v) ? v : DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

function setAudioSession(type: string): string | null {
  try {
    const s = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (!s) return null;
    s.type = type; // "ambient": mixes over his music; the ringer switch mutes it (WebKit's mapping)
    return s.type;
  } catch {
    return null;
  }
}

export function VoiceCoachProvider({ children }: { children: React.ReactNode }) {
  const [restEndsAt, setRestEndsAt] = React.useState<number | null>(null);
  const [session, setSession] = React.useState<Session | null>(null);
  const [status, setStatus] = React.useState<Status | null>(null);
  const [caption, setCaption] = React.useState<string | null>(null);
  const [speaking, setSpeaking] = React.useState(false);
  const [muted, setMuted] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const [effortFor, setEffortForState] = React.useState<EffortTarget | null>(null);
  const [reviewing, setReviewing] = React.useState<string | null>(null);
  const queryClient = useQueryClient();
  const today = useToday();

  // What the session reads at the moment it speaks: never a stale render's copy.
  const r = React.useRef({
    registry: new Map<string, ExercisePlan>(), // keyed "date|name": another day's exercise never overwrites today's
    doneNow: new Set<string>(), // "date|name#set": ticked here before the card's own copy has caught up
    session: null as Session | null,
    queue: [] as string[],
    pumping: false,
    generation: 0, // moves on when a session ends, so its unfinished work stops
    muted: false,
    natural: true,
    naturalReason: null as string | null,
    voice: DEFAULT_VOICE as Voice,
    clips: new Map<string, Promise<Blob | null>>(),
    lines: null as Record<string, string> | null,
    restEndsAt: null as number | null,
    restQuiet: false, // a rest started by a set on another day: timed, never spoken
    tenSaid: false,
    player: null as VoicePlayer | null,
    abort: new AbortController(), // the session's clip fetches; End cancels them
    wake: null as WakeLockSentinel | null,
    wakeState: "unsupported" as "held" | "refused" | "unsupported",
    audioSession: null as string | null,
    startedAt: 0,
    reported: false,
    effortFor: null as EffortTarget | null,
    reviews: new Map<string, Promise<ReviewView | null>>(), // one request per day at a time
    today: "",
  });
  r.current.today = today;

  const setEffortFor = React.useCallback((v: EffortTarget | null) => {
    r.current.effortFor = v;
    setEffortForState(v);
  }, []);

  const setRest = React.useCallback((v: number | null) => {
    r.current.restEndsAt = v;
    setRestEndsAt(v);
  }, []);

  const plans = () => {
    const s = r.current.session;
    return (s?.names ?? []).map((n) => r.current.registry.get(`${s!.date}|${n}`)).filter((e): e is ExercisePlan => Boolean(e));
  };

  const nextSet = (): { ex: ExercisePlan; index: number } | null => {
    for (const ex of plans()) {
      const index = ex.sets.findIndex((s) => !s.done);
      if (index >= 0) return { ex, index };
    }
    return null;
  };

  // ── Speech ──
  const clipFor = (text: string): Promise<Blob | null> => {
    const st = r.current;
    if (!st.natural || st.muted) return Promise.resolve(null);
    const cached = st.clips.get(text);
    if (cached) return cached;
    const gen = st.generation;
    const p = fetch("/api/voice/say", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, voice: st.voice }), signal: st.abort.signal })
      .then(async (res) => {
        if (res.ok) return await res.blob();
        const j = (await res.json().catch(() => null)) as { reason?: string } | null;
        if (gen === st.generation && [401, 429, 503].includes(res.status)) {
          st.natural = false;
          st.naturalReason = j?.reason ?? String(res.status);
          setNote(j?.reason === "no-credits" ? "Using the iPhone's voice: the OpenAI account has no credits." : "Using the iPhone's voice: the natural voice is not answering.");
        }
        return null;
      })
      .catch(() => null);
    st.clips.set(text, p);
    return p;
  };

  const playLine = async (text: string, gen: number): Promise<PlayOutcome | "muted" | "none"> => {
    const st = r.current;
    const player = st.player;
    if (st.muted || !player) {
      await sleep(1200); // the caption still shows, long enough to read
      return "muted";
    }
    // A clip not ready in 2.5 s is said in the phone's voice, so a call is never late.
    const clip = await Promise.race([clipFor(text), sleep(2500).then(() => null)]);
    if (gen !== st.generation) return "none"; // the session ended while this line waited
    if (clip) {
      const outcome = await player.playClip(clip, estimateMs(text));
      if (outcome === "ended") return outcome;
      if (gen !== st.generation) return "none";
    }
    return player.speakDevice(text, estimateMs(text));
  };

  const report = (firstPlay: PlayOutcome | "muted" | "none", ms: number) => {
    const st = r.current;
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    void fetch("/api/voice/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        unlocked: st.player?.unlocked ?? false,
        firstPlay,
        ms: Math.min(120_000, Math.round(ms)),
        wakeLock: st.wakeState,
        audioSession: st.audioSession,
        natural: st.natural,
        naturalReason: st.naturalReason,
        voice: st.voice,
        standalone,
        ua: navigator.userAgent.slice(0, 200),
      }),
    }).catch(() => {});
  };

  const pump = async () => {
    const st = r.current;
    if (st.pumping) return;
    st.pumping = true;
    const gen = st.generation;
    try {
      while (st.queue.length && gen === st.generation) {
        const text = st.queue.shift()!;
        setCaption(text);
        setSpeaking(true);
        window.dispatchEvent(new CustomEvent("siege:voice", { detail: { text } }));
        const outcome = await playLine(text, gen);
        if (!st.reported && gen === st.generation) {
          st.reported = true;
          report(outcome, performance.now() - st.startedAt);
        }
      }
    } finally {
      st.pumping = false;
      if (gen === st.generation) setSpeaking(false);
      // A session started while an older one was still waiting on a line: its queue starts now.
      if (gen !== st.generation && st.session && st.queue.length) void pump();
    }
  };

  const say = (...lines: string[]) => {
    const st = r.current;
    if (!st.session) return;
    for (const line of lines) {
      st.queue.push(line);
      void clipFor(line);
    }
    void pump();
  };

  // ── The screen stays on ──
  const holdScreen = async () => {
    const st = r.current;
    if (!("wakeLock" in navigator)) {
      st.wakeState = "unsupported";
      return;
    }
    try {
      const lock = await navigator.wakeLock.request("screen");
      st.wake = lock;
      st.wakeState = "held";
      lock.addEventListener("release", () => {
        if (r.current.wake === lock) r.current.wake = null;
      });
    } catch {
      st.wakeState = "refused";
    }
  };

  // ── The session's lines from the coach ──
  const loadLines = async (s: Session) => {
    const st = r.current;
    const plan = plans().map((e) => ({ name: e.name, reps: e.reps, bodyweight: e.bodyweight, last: e.last, levelUp: e.levelUp, sets: e.sets.map((x) => ({ load: x.load, reps: x.reps })) }));
    // The lines quote the plan's numbers, so they are reused only while the plan is the same.
    const fingerprint = JSON.stringify(plan);
    try {
      const kept = JSON.parse(localStorage.getItem(LINES_KEY(s.date)) ?? "null") as { fingerprint?: string; lines?: Record<string, string> } | null;
      if (kept?.fingerprint === fingerprint && kept.lines) {
        st.lines = kept.lines;
        return;
      }
    } catch {
      /* write fresh lines */
    }
    try {
      const res = await fetch("/api/voice/script", { method: "POST", headers: { "content-type": "application/json", "x-tz": zone() }, body: JSON.stringify({ plan }) });
      const j = (await res.json().catch(() => null)) as { lines?: Record<string, string> | null; reason?: string } | null;
      if (res.ok && j?.lines) {
        st.lines = j.lines;
        try {
          localStorage.setItem(LINES_KEY(s.date), JSON.stringify({ fingerprint, lines: j.lines })); // a restart with the same plan reuses them
        } catch {
          /* kept for this session only */
        }
      } else if (j?.reason && r.current.session) {
        setNote((n) => (n && !n.startsWith("Ringer") ? n : `Set calls only today. ${j.reason}`));
      }
    } catch {
      /* the set calls carry the session */
    }
  };

  // ── The coach's review of the day ──
  /** Every save of the day's sets has landed, so the server reads what the screen shows. */
  const saved = async (date: string) => {
    for (let t = 0; t < 15_000 && queryClient.isMutating({ mutationKey: ["logset", date] }) > 0; t += 200) await sleep(200);
  };

  const review = (date: string): Promise<ReviewView | null> => {
    const st = r.current;
    const running = st.reviews.get(date);
    if (running) return running;
    const p = (async () => {
      setReviewing(date);
      try {
        await saved(date);
        const res = await fetch("/api/coach/review", { method: "POST", headers: { "content-type": "application/json", "x-tz": zone() }, body: JSON.stringify({ date }) });
        let view = (await res.json().catch(() => null)) as ReviewView | null;
        if (!res.ok || !view || !("review" in view)) return null;
        // Another request (another phone) is writing this day's review: read until it lands, or its mark runs out.
        for (let t = 0; view.pending && t < 150_000; t += 3000) {
          queryClient.setQueryData(["session-review", date], view);
          await sleep(3000);
          const again = await fetch(`/api/coach/review?date=${encodeURIComponent(date)}`, { headers: { "x-tz": zone() }, cache: "no-store" });
          const next = again.ok ? ((await again.json().catch(() => null)) as ReviewView | null) : null;
          if (next && "review" in next) view = next;
        }
        queryClient.setQueryData(["session-review", date], view);
        return view;
      } catch {
        return null;
      } finally {
        st.reviews.delete(date);
        setReviewing((d) => (d === date ? null : d));
      }
    })();
    st.reviews.set(date, p);
    return p;
  };

  /** Waits for the effort tap on the set just ticked, or gives up after a while. */
  const effortAnswered = async (ms: number) => {
    const st = r.current;
    const asked = st.effortFor;
    for (let t = 0; asked && t < ms && st.effortFor === asked; t += 250) await sleep(250);
  };

  const dayComplete = (date: string) => {
    const plans = [...r.current.registry.entries()].filter(([k]) => k.startsWith(`${date}|`)).map(([, v]) => v);
    return plans.length > 0 && plans.every((p) => p.sets.length > 0 && p.sets.every((x) => x.done));
  };

  /** The day's last tick: wait for its effort, then for every save; if the last tick did not save (the card
   *  has un-ticked it), there is no finished day to review, and nothing is asked or paid. */
  const reviewFinishedDay = async (date: string): Promise<ReviewView | null> => {
    await effortAnswered(EFFORT_WAIT_MS);
    await saved(date);
    if (!dayComplete(date)) {
      setReviewing((d) => (d === date ? null : d));
      return null;
    }
    return review(date);
  };

  /** The day's last set went in: the review, read out when it comes, then the session closes. */
  const closeWithReview = (gen: number, date: string) => {
    const st = r.current;
    setStatus("reviewing");
    setReviewing(date); // the card waits too, so it never starts a second review before the last effort tap
    const asked = reviewFinishedDay(date);
    void (async () => {
      const view = await Promise.race([asked, sleep(EFFORT_WAIT_MS + REVIEW_WAIT_MS).then(() => null)]);
      if (gen !== st.generation) return;
      if (view?.review?.spoken && !view.stale) say(view.review.spoken);
      else if (view?.reason) setNote(view.reason);
      finishWhenSaid(gen);
    })();
  };

  const end = (finished = false) => {
    const st = r.current;
    st.generation++;
    st.session = null;
    st.queue = [];
    st.abort.abort();
    st.player?.stop();
    st.wake?.release().catch(() => {});
    st.wake = null;
    setAudioSession("auto");
    setSession(null);
    setSpeaking(false);
    if (finished) {
      setStatus("finished");
      setTimeout(() => setStatus((v) => (v === "finished" ? null : v)), 5000);
    } else {
      setStatus(null);
      setCaption(null);
    }
  };

  const finishWhenSaid = (gen: number) => {
    void (async () => {
      while (gen === r.current.generation && (r.current.pumping || r.current.queue.length)) await sleep(250);
      if (gen === r.current.generation) end(true);
    })();
  };

  const start = (s: Session) => {
    const st = r.current;
    if (st.session) return;
    st.generation++;
    st.session = s;
    st.queue = [];
    st.abort = new AbortController();
    st.clips.clear();
    st.lines = null;
    st.natural = true;
    st.naturalReason = null;
    st.reported = false;
    st.tenSaid = false;
    st.muted = false;
    setEffortFor(null);
    st.voice = savedVoice();
    st.player ??= new VoicePlayer();
    // Inside the tap: sound and the screen lock both need it.
    const unlocking = st.player.unlock();
    void holdScreen();
    st.audioSession = setAudioSession("ambient");
    st.startedAt = performance.now();
    const opener = openerLine(s.focus, s.names.length);
    void clipFor(opener);
    setSession(s);
    setStatus("starting");
    setMuted(false);
    // An iPhone mutes this kind of sound with the ringer switch; said once, at the start.
    setNote(/iPhone|iPad/.test(navigator.userAgent) ? "Ringer switch on to hear the coach. It plays over your music." : null);
    setCaption(null);
    const gen = st.generation;
    void (async () => {
      await unlocking;
      if (gen !== st.generation) return;
      if (!st.player!.unlocked) setNote("Sound did not start. Check the volume, then tap End and start again.");
      say(opener);
      await loadLines(s);
      if (gen !== st.generation) return;
      setStatus("running");
      const next = nextSet();
      if (!next) {
        say(wrapUpLine(s.focus, plans()));
        closeWithReview(gen, s.date);
        return;
      }
      say(st.lines?.[next.ex.name] ?? introLine(next.ex), setCall(next.ex, next.index, true));
    })();
  };

  // ── Events from the workout card ──
  const publish = (date: string, plan: ExercisePlan) => {
    const st = r.current;
    const key = `${date}|${plan.name}`;
    plan.sets.forEach((s, i) => {
      if (s.done) st.doneNow.delete(`${key}#${i}`);
    });
    st.registry.set(key, { ...plan, sets: plan.sets.map((s, i) => (st.doneNow.has(`${key}#${i}`) ? { ...s, done: true } : s)) });
  };

  const setDone = (date: string, name: string, index: number, entry: { load: number | null; reps: number | null }, pr: boolean) => {
    const st = r.current;
    const key = `${date}|${name}`;
    st.doneNow.add(`${key}#${index}`);
    const ex = st.registry.get(key);
    if (ex?.sets[index]) ex.sets[index] = { load: entry.load, reps: entry.reps, done: true };
    setEffortFor({ date, name, index });
    if (!st.session || date !== st.session.date) {
      // No session, or a set from another day: the plain rest, as ever, and nothing said.
      st.restQuiet = Boolean(st.session);
      setRest(Date.now() + REST_SECONDS * 1000);
      // Today's last set, without the voice coach: the review is written for the card.
      if (date === st.today && dayComplete(date)) {
        setReviewing(date);
        void reviewFinishedDay(date);
      }
      return;
    }
    st.restQuiet = false;
    const next = nextSet();
    if (!next) {
      setRest(null);
      say(...(pr ? [RECORD] : []), wrapUpLine(st.session.focus, plans()));
      closeWithReview(st.generation, date);
      return;
    }
    st.tenSaid = false;
    setRest(Date.now() + REST_SECONDS * 1000);
    const lines = [...(pr ? [RECORD] : []), restLine()];
    if (next.ex.name !== name) lines.push(st.lines?.[next.ex.name] ?? introLine(next.ex));
    say(...lines);
    void clipFor(TEN_SECONDS);
    void clipFor(setCall(next.ex, next.index, false));
  };

  const setUndone = (date: string, name: string, index: number) => {
    const st = r.current;
    const key = `${date}|${name}`;
    st.doneNow.delete(`${key}#${index}`);
    const asked = st.effortFor;
    if (asked && asked.date === date && asked.name === name && asked.index === index) setEffortFor(null);
    const ex = st.registry.get(key);
    if (ex?.sets[index]) ex.sets[index] = { ...ex.sets[index], done: false };
  };

  const callNextSet = () => {
    const next = nextSet();
    if (next) say(setCall(next.ex, next.index, false));
  };

  const skipRest = () => {
    const st = r.current;
    setRest(null);
    if (st.session && !st.restQuiet) {
      st.queue = st.queue.filter((l) => l !== TEN_SECONDS);
      callNextSet();
    }
  };

  const addRest = () => {
    const st = r.current;
    const v = (st.restEndsAt ?? Date.now()) + 30_000;
    setRest(v);
    if (st.session && !st.restQuiet) {
      if (v - Date.now() > 10_500) st.tenSaid = false;
      say(MORE_REST);
    }
  };

  const toggleMute = () => {
    const st = r.current;
    st.muted = !st.muted;
    setMuted(st.muted);
    if (st.muted) st.player?.stop();
  };

  // The rest countdown during a session. Driven by the end time: after a frozen page it catches up once.
  React.useEffect(() => {
    if (!session || restEndsAt == null) return;
    const tick = () => {
      const st = r.current;
      const ends = st.restEndsAt;
      if (!st.session || ends == null) return;
      const left = ends - Date.now();
      if (st.restQuiet) {
        if (left <= 0) setRest(null);
        return;
      }
      if (left <= 0) {
        setRest(null);
        try {
          navigator.vibrate?.(200);
        } catch {
          /* no vibration here */
        }
        callNextSet();
        return;
      }
      if (!st.tenSaid && left <= 10_500) {
        st.tenSaid = true;
        if (left > 2_000) say(TEN_SECONDS);
      }
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, restEndsAt]);

  // Coming back to the page: the countdown catches up, and the screen lock is taken again (a phone drops it
  // whenever the page is hidden).
  React.useEffect(() => {
    if (!session) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !r.current.session) return;
      if (!r.current.wake) void holdScreen();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const api: VoiceCoach = {
    restEndsAt,
    skipRest,
    addRest,
    active: session != null,
    status,
    caption,
    speaking,
    muted,
    note,
    start,
    end: () => end(false),
    toggleMute,
    publish,
    setDone,
    setUndone,
    effortFor,
    clearEffort: () => setEffortFor(null),
    reviewing,
    review,
  };

  return (
    <Ctx.Provider value={api}>
      {children}
      {(session || status === "finished") && <CoachBar api={api} />}
    </Ctx.Provider>
  );
}

function useSecondsLeft(endsAt: number | null): number | null {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (endsAt == null) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [endsAt]);
  return endsAt == null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
}

// Pinned under the header, where the rest timer sits without a session; it carries the rest controls.
function CoachBar({ api }: { api: VoiceCoach }) {
  const left = useSecondsLeft(api.active ? api.restEndsAt : null);
  const reviewing = api.status === "reviewing" && !api.speaking;
  const text = reviewing ? "Reviewing the session." : api.caption ?? (api.status === "starting" ? "Getting today's numbers." : "Coach on.");
  return (
    <div className="fixed inset-x-0 top-[calc(60px+env(safe-area-inset-top))] z-40 mx-auto max-w-2xl px-4" role="region" aria-label="Voice coach">
      <div className="rounded-2xl bg-[hsl(var(--foreground))] px-3 pb-1.5 pt-2.5 text-[hsl(var(--background))] shadow-lg">
        <div className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", api.speaking ? "animate-pulse bg-[hsl(var(--chart-3))]" : "bg-white/35")}
          />
          <p className="line-clamp-2 flex-1 text-sm leading-snug" data-testid="voice-caption">
            {api.status === "finished" ? `${text} Session done.` : text}
          </p>
        </div>
        {api.note && <p className="mt-1 pl-5 text-[11px] leading-snug opacity-70">{api.note}</p>}
        {api.effortFor && api.active && (left != null || api.status === "reviewing") && <EffortChips target={api.effortFor} onDone={api.clearEffort} />}
        <div className="mt-1 flex items-center gap-1 pl-3">
          {left != null && (
            <>
              <Timer className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
              <span className="text-sm font-bold tabular-nums" aria-label={`${left} seconds of rest left`}>
                {left}s
              </span>
              <button onClick={api.addRest} className="ml-1 h-11 rounded-full px-3 text-xs font-medium active:bg-white/15">
                +30s
              </button>
              <button onClick={api.skipRest} aria-label="skip rest" className="h-11 rounded-full px-3 text-xs font-medium active:bg-white/15">
                Skip
              </button>
            </>
          )}
          {api.active && (
            <>
              <button
                onClick={api.toggleMute}
                aria-label={api.muted ? "Unmute the coach" : "Mute the coach"}
                aria-pressed={api.muted}
                className="ml-auto grid h-11 w-11 place-items-center rounded-full active:bg-white/15"
              >
                {api.muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </button>
              <button onClick={api.end} aria-label="End the voice coach" className="h-11 rounded-full px-3 text-xs font-semibold active:bg-white/15">
                End
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
