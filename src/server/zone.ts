// The time zone of the request being served. Siege's data functions work out "today", history windows,
// meal times and the evening check-in in the owner's local time; each request carries its zone (the
// device's), held here for that request alone. Never process.env.TZ: on Vercel, one instance serves
// several requests at once, and a process-wide zone would leak from one request into another.
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<string>();
export const DEFAULT_ZONE = "Africa/Lagos";

/** A real IANA zone from a request header, or Lagos. */
export function zoneFrom(raw: string | null): string {
  if (!raw || raw.length > 64) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: raw });
    return raw;
  } catch {
    return DEFAULT_ZONE;
  }
}

export const withZone = <T>(zone: string, fn: () => Promise<T>): Promise<T> => store.run(zone, fn);
export const currentZone = () => store.getStore() ?? DEFAULT_ZONE;

/** yyyy-MM-dd of an instant, in the request's zone. */
export function localDateStr(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: currentZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** The local date `days` days before now. */
export const localDaysAgo = (days: number) => localDateStr(new Date(Date.now() - days * 86_400_000));

/** Hour (0-23) and minute of an instant, in the request's zone. */
export function localClock(d: Date = new Date()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: currentZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return { hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0), minute: Number(parts.find((p) => p.type === "minute")?.value ?? 0) };
}
