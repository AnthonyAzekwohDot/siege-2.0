// Who may use Siege. One owner, several devices. A device signs in once, with a short code made on a
// device already signed in (Settings, Devices) or by a setup link made on the owner's computer
// (scripts/pair-link.mjs), and then holds a session cookie. Every API route checks that cookie against the
// database; the page gate in src/proxy.ts only redirects devices with no cookie at all.
import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { pool, query, transaction } from "@/server/db";

export const COOKIE = "siege_session";
const SESSION_DAYS = 90; // sliding: each use pushes it out again, up to a year from signing in
const SESSION_MAX_DAYS = 365;
const CODE_MINUTES = 10;
// Crockford base32: no I, L, O or U, so a code read aloud or off a screen cannot be mistyped into another.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const hash = (s: string) => createHash("sha256").update(s).digest("base64url");

/** A code like K7Q2-M9XD: 40 bits, single use, valid for minutes, kept only as a hash. */
function newCode(): string {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((b) => ALPHABET[b % 32]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** What a person typed, made comparable: upper case, no spaces or dashes, the confusable letters read as digits. */
export function normaliseCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[OIL]/g, (c) => (c === "O" ? "0" : "1"))
    .replace(/U/g, "V");
}

export async function createPairingCode(minutes = CODE_MINUTES): Promise<{ code: string; expiresAt: string }> {
  const code = newCode();
  const r = await pool().query(
    "insert into pairing_code (code_hash, expires_at) values ($1, now() + make_interval(mins => $2)) returning expires_at",
    [hash(normaliseCode(code)), minutes],
  );
  return { code, expiresAt: new Date(r.rows[0].expires_at).toISOString() };
}

function clientIp(request: NextRequest): string {
  return request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export type PairResult = { ok: true; token: string } | { ok: false; status: number; error: string };

/** Trades a code for a new session. Ten wrong codes from one address in 15 minutes and that address is
 *  refused for a while. There is deliberately no limit across all addresses: a code is 40 bits and lives
 *  ten minutes, so guessing from many addresses at once is still hopeless, and a global limit would only
 *  let a stranger lock the owner out. One transaction under a lock of the address's own (not the writers'
 *  lock, so guessing never holds up his data), so a burst cannot all read the same count; and a code is
 *  spent only if its session is created with it. Two devices racing for one code are settled by the row. */
export async function redeemCode(request: NextRequest, typed: string, label: string): Promise<PairResult> {
  const ipHash = hash(`siege:${clientIp(request)}`);
  const code = normaliseCode(typed);
  const tooMany = { ok: false as const, status: 429, error: "Too many wrong codes. Wait a few minutes, then make a new code." };
  const failures = () => query<{ mine: number }>("select count(*)::int as mine from auth_failure where ip_hash = $1 and at > now() - interval '15 minutes'", [ipHash]);
  // An address already refused is answered without a transaction, so a flood of guesses holds nothing open.
  if ((await failures()).rows[0].mine >= 10) return tooMany;
  // Then the count is taken again, authoritatively, under a lock of this address's own.
  return transaction(async (): Promise<PairResult> => {
    if ((await failures()).rows[0].mine >= 10) return tooMany;
    const used = /^[0-9A-Z]{8}$/.test(code)
      ? await query("update pairing_code set used_at = now() where code_hash = $1 and used_at is null and expires_at > now() returning id", [hash(code)])
      : { rowCount: 0 };
    if (!used.rowCount) {
      // Recorded, and committed with this answer: a wrong code is not rolled back.
      await query("insert into auth_failure (ip_hash) values ($1)", [ipHash]);
      await query("delete from auth_failure where at < now() - interval '1 day'");
      return { ok: false, status: 401, error: "That code is wrong, used, or expired. Make a new one on a device that is signed in." };
    }
    const token = randomBytes(32).toString("base64url");
    await query("insert into device_session (token_hash, label, expires_at) values ($1, $2, now() + make_interval(days => $3))", [
      hash(token),
      label.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || "This device",
      SESSION_DAYS,
    ]);
    return { ok: true, token };
  }, `pair:${ipHash}`);
}

export function setSessionCookie(response: NextResponse, request: NextRequest, token: string) {
  response.cookies.set(COOKIE, token, {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_DAYS * 86400,
  });
}

export interface Session {
  id: string;
  label: string;
}

/** The session this request carries, or null. A session used after ten idle minutes is pushed out again. */
export async function currentSession(request: NextRequest): Promise<Session | null> {
  const token = request.cookies.get(COOKIE)?.value;
  if (!token || token.length !== 43) return null;
  const db = pool();
  const r = await db.query(
    "select id, label, last_seen_at < now() - interval '10 minutes' as stale from device_session where token_hash = $1 and revoked_at is null and expires_at > now()",
    [hash(token)],
  );
  const row = r.rows[0];
  if (!row) return null;
  if (row.stale) {
    await db.query(
      "update device_session set last_seen_at = now(), expires_at = least(created_at + make_interval(days => $2), now() + make_interval(days => $3)) where id = $1",
      [row.id, SESSION_MAX_DAYS, SESSION_DAYS],
    );
  }
  return { id: row.id, label: row.label };
}

/** For API routes: the session, or a 401 the route returns as it is. */
export async function requireSession(request: NextRequest): Promise<Session | NextResponse> {
  const s = await currentSession(request).catch(() => null);
  return s ?? NextResponse.json({ error: "Sign in on this device first.", code: "signed-out" }, { status: 401 });
}

export async function listSessions() {
  const r = await pool().query(
    "select id, label, created_at, last_seen_at from device_session where revoked_at is null and expires_at > now() order by last_seen_at desc",
  );
  return r.rows as { id: string; label: string; created_at: string; last_seen_at: string }[];
}

export async function revokeSession(id: string) {
  await pool().query("update device_session set revoked_at = now() where id = $1 and revoked_at is null", [id]);
}
