"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** What this device is called in Settings, Devices. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Computer";
  if (standalone) return `${device}, the installed app`;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${device}`;
}

export default function PairPage() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(false);

  const submit = async (value: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/auth/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: value, label: deviceLabel() }) });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!r.ok || !body?.ok) {
        setError(body?.error ?? "That did not work. Try again.");
        setBusy(false);
        return;
      }
      window.location.replace("/");
    } catch {
      setError("Siege could not be reached. Check the connection and try again.");
      setBusy(false);
    }
  };

  // A setup link carries its code after the #, which never reaches a server log.
  useEffect(() => {
    let fromLink = "";
    try {
      fromLink = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      setError("That setup link is damaged. Type the code instead.");
    }
    if (fromLink && !tried.current) {
      tried.current = true;
      history.replaceState(null, "", "/pair");
      setCode(fromLink);
      void submit(fromLink);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="min-h-dvh flex items-center justify-center px-6 py-12 bg-background">
      <form
        className="w-full max-w-sm rounded-2xl border bg-card p-6 grid gap-5 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(code);
        }}
      >
        <div className="grid gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Sign in this device</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            On a device already signed in, open Settings, then Devices, and tap Add a device. Type the code it shows here. Each code works once, for ten minutes.
          </p>
        </div>
        <label className="grid gap-2">
          <span className="text-sm font-medium">Code</span>
          <input
            className="h-14 rounded-xl border px-4 text-center text-2xl font-semibold tracking-[0.3em] uppercase bg-background"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="XXXX-XXXX"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            inputMode="text"
            aria-describedby={error ? "pair-error" : undefined}
          />
        </label>
        {error && (
          <p id="pair-error" role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy || code.replace(/[\s-]/g, "").length < 8}>
          {busy ? "Signing in" : "Sign in"}
        </Button>
      </form>
    </main>
  );
}
