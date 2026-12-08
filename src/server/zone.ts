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

/** Calendar arithmetic on a yyyy-MM-dd date, with no clock involved (so no daylight-saving edge). */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The Monday on or before a yyyy-MM-dd date. */
export function mondayOf(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 is Sunday
  return addDays(ymd, dow === 0 ? -6 : 1 - dow);
}

/** The local date `days` calendar days before today, in the request's zone. */
export const localDaysAgo = (days: number) => addDays(localDateStr(), -days);

/** Hour (0-23) and minute of an instant, in the request's zone. */
export function localClock(d: Date = new Date()): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: currentZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return { hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0), minute: Number(parts.find((p) => p.type === "minute")?.value ?? 0) };
}
