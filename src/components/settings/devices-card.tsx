"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";

interface Device {
  id: string;
  label: string;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

const post = (body: object) =>
  fetch("/api/auth/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The devices signed in to Siege: add one with a code, sign one out. */
export function DevicesCard() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/auth/devices", { cache: "no-store" });
    if (r.ok) setDevices(((await r.json()) as { devices: Device[] }).devices);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addDevice = async () => {
    setError(null);
    const r = await post({ action: "code" });
    if (!r.ok) return setError("No code could be made. Try again.");
    setCode((await r.json()) as { code: string; expiresAt: string });
  };

  const remove = async (id: string) => {
    setError(null);
    const r = await post({ action: "remove", id }).catch(() => null);
    if (!r?.ok) setError("That device could not be removed. Try again.");
    void load();
  };

  // Leaves only once the server has ended the session; a failed sign-out says so and stays here, signed in.
  const signOut = async () => {
    setError(null);
    const r = await post({ action: "signout" }).catch(() => null);
    // 401: the session had already ended, which is what was asked for.
    if (!r || (!r.ok && r.status !== 401)) return setError("Not signed out: the server did not answer. Try again.");
    window.location.assign("/pair");
  };

  return (
    <section className="glass-card p-5" aria-labelledby="devices-h">
      <h3 id="devices-h" className="text-sm font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] mb-1">
        Devices
      </h3>
      <p className="text-xs text-[hsl(var(--muted-foreground))] mb-3 leading-relaxed">
        Only devices signed in here can see or change Siege, or use the coach.
      </p>
      <ul className="grid">
        {(devices ?? []).map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3 py-3 border-b border-[hsl(var(--border))] last:border-0">
            <span className="min-w-0">
              <span className="block text-sm font-medium truncate">
                {d.label}
                {d.current ? " (this one)" : ""}
              </span>
              <span className="block text-xs text-[hsl(var(--muted-foreground))]">Last used {format(new Date(d.last_seen_at), "d MMM, HH:mm")}</span>
            </span>
            {d.current ? (
              <Button type="button" variant="outline" size="sm" onClick={signOut}>
                Sign out
              </Button>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => remove(d.id)} aria-label={`Remove ${d.label}`}>
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      {code ? (
        <div className="mt-4 rounded-xl bg-[hsl(var(--muted))] p-4 text-center" aria-live="polite">
          <p className="text-xs text-[hsl(var(--muted-foreground))]">On the other device, open Siege and type</p>
          <p className="my-2 text-3xl font-bold tracking-[0.25em]">{code.code}</p>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">It works once, until {format(new Date(code.expiresAt), "HH:mm")}.</p>
        </div>
      ) : (
        <Button type="button" className="w-full mt-4" onClick={addDevice}>
          Add a device
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-[hsl(var(--destructive))] mt-2">
          {error}
        </p>
      )}
    </section>
  );
}
