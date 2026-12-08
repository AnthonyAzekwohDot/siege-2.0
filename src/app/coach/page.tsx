"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

interface Msg {
  key: string;
  role: "user" | "assistant";
  text: string;
  note?: string | null;
}
interface ThreadItem {
  id: string;
  title: string;
  updated_at: string;
}
interface State {
  enabled: boolean;
  capCents: number;
  spentMicros: number;
  configured: boolean;
}

// The questions that come up most, one tap each.
const PROMPTS = [
  { label: "Today's call", text: "What's my plan today? Give me today's lifts with the loads to use, and what's left of my food and protein." },
  { label: "Review my last workout", text: "Review my last workout against the plan. What should I do next session, lift by lift?" },
  { label: "How's my week?", text: "How did the last 7 days go? Be straight with me, and give me the one thing to fix." },
  { label: "Set up my sprint", text: "Help me set up the sprint properly. What should I enter in Settings for weight, goal weight, start date, deficit and protein, and why?" },
  { label: "Low energy today", text: "I'm low on energy today. How should I adjust today's session and food without breaking the plan?" },
];

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const money = (micros: number) => `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;

export default function CoachPage() {
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [state, setState] = useState<State | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    const r = await fetch("/api/coach", { headers: { "x-tz": tz() }, cache: "no-store" });
    if (r.status === 401) return window.location.assign("/pair");
    if (r.ok) {
      const j = (await r.json()) as { threads: ThreadItem[]; state: State };
      setThreads(j.threads);
      setState(j.state);
    }
  }, []);

  const open = useCallback(async (id: string) => {
    setError(null);
    const r = await fetch(`/api/coach?t=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!r.ok) return setError("That conversation could not be opened.");
    const j = (await r.json()) as { id: string; messages: { seq: number; role: "user" | "assistant"; text: string; note: string | null }[] };
    setThreadId(j.id);
    setMessages(j.messages.map((m) => ({ key: `s${m.seq}`, role: m.role, text: m.text, note: m.note })));
    setShowList(false);
    window.history.replaceState(null, "", `/coach?t=${j.id}`);
  }, []);

  useEffect(() => {
    void loadList();
    const t = new URLSearchParams(window.location.search).get("t");
    if (t) void open(t);
  }, [loadList, open]);

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  const fresh = () => {
    setThreadId(null);
    setMessages([]);
    setError(null);
    setShowList(false);
    window.history.replaceState(null, "", "/coach");
    box.current?.focus();
  };

  async function ask(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    setBusy(true);
    setError(null);
    setText("");
    const answerKey = `a${Date.now()}`;
    setMessages((all) => [...all, { key: `q${Date.now()}`, role: "user", text: question }, { key: answerKey, role: "assistant", text: "" }]);
    const patch = (f: (m: Msg) => Msg) => setMessages((all) => all.map((m) => (m.key === answerKey ? f(m) : m)));
    try {
      const res = await fetch("/api/coach", { method: "POST", headers: { "content-type": "application/json", "x-tz": tz() }, body: JSON.stringify({ threadId, text: question }) });
      if (res.status === 401) {
        window.location.assign("/pair");
        return;
      }
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? "The coach could not answer.");
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let finished = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as { t: string; id?: string; d?: string; message?: string; note?: string | null };
          if (ev.t === "thread" && ev.id) {
            if (!threadId) window.history.replaceState(null, "", `/coach?t=${ev.id}`);
            setThreadId(ev.id);
          } else if (ev.t === "text" && ev.d) patch((m) => ({ ...m, text: m.text + ev.d }));
          else if (ev.t === "done") {
            finished = true;
            if (ev.note) patch((m) => ({ ...m, note: ev.note }));
          } else if (ev.t === "error") throw new Error(ev.message ?? "The coach could not answer.");
        }
      }
      if (!finished) throw new Error("The answer was interrupted. It may still be saved; open this conversation again in a moment.");
      void loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The coach could not answer.");
      setMessages((all) => all.filter((m) => !(m.key === answerKey && !m.text)));
    } finally {
      setBusy(false);
    }
  }

  const empty = messages.length === 0;
  const off = state && (!state.enabled || !state.configured);

  return (
    <div className="max-w-2xl mx-auto p-4 pb-40 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-[hsl(var(--muted-foreground))]">
          {state ? `This month ${money(state.spentMicros)} of ${money(state.capCents * 10_000)}` : " "}
        </p>
        <div className="flex gap-2">
          {threads.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={() => setShowList((v) => !v)} aria-expanded={showList}>
              Earlier
            </Button>
          )}
          {!empty && (
            <Button type="button" variant="outline" size="sm" onClick={fresh}>
              New
            </Button>
          )}
        </div>
      </div>

      {showList && (
        <ul className="glass-card p-2" aria-label="Earlier conversations">
          {threads.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => open(t.id)} className="w-full text-left px-3 py-3 rounded-xl min-h-11 text-sm active:bg-[rgba(0,0,0,0.04)]">
                <span className="block font-medium truncate">{t.title}</span>
                <span className="block text-xs text-[hsl(var(--muted-foreground))]">{new Date(t.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {off && (
        <p className="glass-card p-4 text-sm">{!state?.configured ? "The coach is not connected yet." : "The coach is off. Turn it on in Settings."}</p>
      )}

      {empty && !off && (
        <section className="glass-card p-5 space-y-4" aria-labelledby="coach-h">
          <div>
            <h2 id="coach-h" className="text-lg font-semibold">Your coach</h2>
            <p className="text-sm text-[hsl(var(--muted-foreground))] leading-relaxed">
              It reads your plan, your sets, your food and your weigh-ins, and answers from them. It can&rsquo;t change anything; it tells you what to do.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {PROMPTS.map((p) => (
              <button key={p.label} type="button" onClick={() => ask(p.text)} disabled={busy} className="min-h-11 px-4 rounded-full border text-sm font-medium bg-[hsl(var(--card))] active:bg-[rgba(0,0,0,0.04)] disabled:opacity-50">
                {p.label}
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="space-y-3" aria-live="polite">
        {messages.map((m) => (
          <div key={m.key} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <div
              className={`max-w-[88%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap break-words ${
                m.role === "user" ? "bg-[hsl(var(--primary))] text-white" : "glass-card"
              }`}
            >
              {m.text || (m.role === "assistant" ? <span className="text-[hsl(var(--muted-foreground))]">Thinking</span> : null)}
              {m.note === "cut short" && <span className="block mt-2 text-xs text-[hsl(var(--muted-foreground))]">The answer was cut short.</span>}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>

      {error && (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {error}
        </p>
      )}

      <form
        className="fixed left-0 right-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 px-4"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
      >
        <div className="max-w-2xl mx-auto glass-card p-2 flex items-end gap-2">
          <label htmlFor="coach-q" className="sr-only">
            Ask the coach
          </label>
          <textarea
            id="coach-q"
            ref={box}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) {
                e.preventDefault();
                void ask(text);
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder={off ? "The coach is off" : "Ask the coach"}
            disabled={Boolean(off)}
            className="flex-1 resize-none bg-transparent px-3 py-2.5 text-[16px] max-h-40 outline-none"
          />
          <Button type="submit" disabled={busy || !text.trim() || Boolean(off)}>
            {busy ? "..." : "Ask"}
          </Button>
        </div>
      </form>
    </div>
  );
}
