// The second review's fixes, against a local copy of the database and a stand-in for the Claude API (no
// real call is made and nothing is billed). One photo goes to the private Blob store and is deleted after.
// DATABASE_URL=postgresql://... node scripts/e2e-hardening.mjs   (npm run build first)
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit, chromium } = req("playwright-core");
const pg = req("pg");
const { del } = createRequire(`${process.cwd()}/package.json`)("@vercel/blob");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3245;
const STUB_PORT = 3246;
const BASE = `http://localhost:${PORT}`;
const LOG = `${tmpdir()}/siege-e2e-hardening.log`;
const lines = [];
const out = (s) => {
  lines.push(s);
  console.log(s);
};
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  out(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 240)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── A stand-in for the Claude API: streams the events the SDK reads, in one of several behaviours. ──
const stub = { mode: "ok", delay: 0, requests: [] };
const sse = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
const server = createServer((rq, res) => {
  let body = "";
  rq.on("data", (d) => (body += d));
  rq.on("end", async () => {
    stub.requests.push({ headers: rq.headers, body: JSON.parse(body || "{}") });
    if (stub.mode === "busy") {
      res.writeHead(529, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
    }
    await wait(stub.delay);
    if (stub.mode === "think-break") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      sse(res, "message_start", { message: { id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
      sse(res, "content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
      sse(res, "content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "Weighing today's lifts." } });
      await wait(200);
      return res.socket.destroy();
    }
    const model = stub.mode === "fallback" ? "claude-opus-4-8" : "claude-opus-5-5";
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    sse(res, "message_start", { message: { id: "msg_stub", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
    sse(res, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    sse(res, "content_block_delta", { index: 0, delta: { type: "text_delta", text: "Lower A today: goblet squat 4 x 10 at 15 kg." } });
    if (stub.mode === "break") {
      await wait(200); // let the text reach the app, then cut the connection
      return res.socket.destroy();
    }
    sse(res, "content_block_stop", { index: 0 });
    const usage = { input_tokens: 1000, output_tokens: stub.mode === "fallback" ? 200 : 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    if (stub.mode === "fallback") {
      usage.iterations = [
        { type: "message", model: null, input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null },
        { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null },
      ];
    }
    sse(res, "message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
    sse(res, "message_stop", {});
    res.end();
  });
});
await new Promise((r) => server.listen(STUB_PORT, "127.0.0.1", r));

const app = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], {
  detached: true, // its own process group: next start runs the server as a child, and both must go
  env: { ...process.env, DATABASE_URL: DB, ANTHROPIC_API_KEY: "sk-ant-test-stand-in", ANTHROPIC_BASE_URL: `http://127.0.0.1:${STUB_PORT}` },
  stdio: ["ignore", "pipe", "pipe"],
});
// Stops the whole group (the CLI and the server it starts). Also on any exit, so a crash leaves nothing running.
const stopServer = (sig) => {
  try {
    process.kill(-app.pid, sig);
  } catch {}
};
process.on("exit", () => stopServer("SIGKILL"));
// Signals do not run exit handlers, and the server's own group no longer receives a terminal's Ctrl-C.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
let serverLog = "";
app.stdout.on("data", (d) => (serverLog += d));
app.stderr.on("data", (d) => (serverLog += d));
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`${BASE}/pair`)).status < 500) break;
  } catch {}
  await wait(500);
}

const db = new pg.Client({ connectionString: DB });
await db.connect();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const sha = (s) => createHash("sha256").update(s).digest("base64url");
const code = (c) => db.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '10 minutes')", [sha(c.replace("-", ""))]);
const pair = (c, ip, label = "Test device") =>
  fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-real-ip": ip }, body: JSON.stringify({ code: c, label }) });
const cookieOf = (r) => (r.headers.get("set-cookie") ?? "").split(";")[0];
let cookie = "";
const rpc = (fn, args, tz = "Africa/Lagos") =>
  fetch(`${BASE}/api/data`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": tz, cookie }, body: JSON.stringify({ fn, args }) });
const call = async (fn, ...args) => {
  const r = await rpc(fn, args);
  const j = await r.json();
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${j.error}`);
  return j.data;
};
const ask = (text, threadId = null) =>
  fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": "Africa/Lagos", cookie }, body: JSON.stringify({ threadId, text }) });
const events = async (r) => (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const lastUsage = async () => (await db.query("select id, cost_micros, ok, error, note from coach_usage order by created_at desc limit 1")).rows[0];
const count = async (table) => Number((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n);
const savedProfile = (await db.query("select * from user_profiles where id = 'default-user'")).rows[0];
let browser;
let uploaded = null;

try {
  await db.query("delete from auth_failure");
  await code("AB12-CD34");
  const first = await pair("AB12-CD34", "10.0.0.99");
  cookie = cookieOf(first);
  check("signed in for the run", first.status === 200 && cookie.startsWith("siege_session="), first.status);

  // ── Sign-in: no lockout across addresses; per address, a burst cannot slip past the count ──
  for (let a = 1; a <= 5; a++) for (let i = 0; i < 10; i++) await pair("QQQQ-QQQQ", `10.0.0.${a}`);
  await code("JK90-MN12");
  const sixth = await pair("JK90-MN12", "10.0.0.6");
  check("fifty wrong codes from five addresses do not lock the owner out", sixth.status === 200, sixth.status);
  const burst = await Promise.all(Array.from({ length: 20 }, () => pair("QQQQ-QQQQ", "10.0.0.7").then((r) => r.status)));
  check("twenty guesses at once from one address: exactly ten counted, the rest refused", burst.filter((s) => s === 401).length === 10 && burst.filter((s) => s === 429).length === 10, burst.join(","));
  await db.query("delete from auth_failure");

  // A code is spent only together with its session.
  await db.query(`create or replace function siege_test_fail() returns trigger language plpgsql as $$ begin if new.label = 'FAIL-ME' then raise exception 'stand-in failure'; end if; return new; end $$`);
  await db.query("create trigger siege_test_fail before insert on device_session for each row execute function siege_test_fail()");
  await code("PQ34-RS56");
  const failed = await pair("PQ34-RS56", "10.0.0.8", "FAIL-ME");
  const still = (await db.query("select used_at from pairing_code where code_hash = $1", [sha("PQ34RS56")])).rows[0];
  check("when the session cannot be made, the code is not used up", failed.status >= 500 && still && still.used_at === null, `${failed.status} used_at=${still?.used_at}`);
  const retry = await pair("PQ34-RS56", "10.0.0.8");
  check("and the same code then works", retry.status === 200, retry.status);
  await db.query("drop trigger siege_test_fail on device_session; drop function siege_test_fail()");

  // ── The data route: every function has an exact argument list, and nothing else is called ──
  const unknown = await rpc("dropEverything", []);
  check("a function that is not on the list is refused", unknown.status === 400, unknown.status);
  check("a history window out of range is refused", (await rpc("getDailyLogsHistory", [99999])).status === 400);
  check("a call missing an argument it needs is refused", (await rpc("updateSteps", [today])).status === 400);
  const rqContext = { client: {}, queryKey: ["user-profile"], signal: {}, meta: null };
  check("a function React Query is handed bare still answers (its context argument is dropped)", (await rpc("getUserProfile", [rqContext])).status === 200 && (await rpc("getBenchmarks", [rqContext])).status === 200);
  await call("getOrCreateMindLog", today); // as the Mind page does on opening
  const mind = await call("addMindEntry", today, { blockId: "draw-am", blockTitle: "Drawing", category: "drawing", plannedMinutes: 45 });
  const entry = mind.entries.find((e) => e.blockId === "draw-am");
  check("a Mind entry with a made-up status is refused", (await rpc("updateMindEntry", [today, entry.id, { status: "nonsense" }])).status === 400);
  // Exactly what the completion dialog sends (src/app/mind/page.tsx), with no photo and with one.
  const dialog = { status: "done", actualMinutes: 45, rating: 3, note: "", fundamentals: ["gesture"], stretchLevel: "stretch", masterReference: undefined, artefactUrl: undefined, completedAt: new Date().toISOString() };
  check("the completion dialog's own update goes through, without a photo", (await rpc("updateMindEntry", [today, entry.id, dialog])).status === 200);
  check("and with a photo Siege kept", (await rpc("updateMindEntry", [today, entry.id, { ...dialog, artefactUrl: "/api/artefacts/sessions/0b5e9c3a-1d2f-4e6a-9b7c-8d9e0f1a2b3c.jpg" }])).status === 200);
  check("a malformed push subscription is refused as a bad request, not a server error", (await rpc("savePushSubscription", ["http://evil.example/x", "B".repeat(87), "a".repeat(22)])).status === 400);
  const upd = await rpc("updateMindEntry", [today, entry.id, { note: "kept", bogus: "dropped", id: "hijack" }]);
  const after = (await call("getOrCreateMindLog", today)).entries.find((e) => e.blockId === "draw-am");
  check("a Mind update keeps the fields it may change and drops the rest", upd.status === 200 && after.note === "kept" && !("bogus" in after) && after.id === entry.id, `${upd.status} ${JSON.stringify(after).slice(0, 120)}`);
  const qsrc = readFileSync("src/server/queries.ts", "utf8");
  const vsrc = readFileSync("src/server/validate.ts", "utf8");
  const fns = [...qsrc.matchAll(/^export async function (\w+)/gm)].map((m) => m[1]);
  const bare = fns.filter((f) => !new RegExp(`^\\s+${f}:`, "m").test(vsrc));
  check(`all ${fns.length} data functions have an argument list`, fns.length > 30 && bare.length === 0, bare.join(","));

  // ── Time zones: each request in its own zone, even when they overlap ──
  if (new Date().getUTCMinutes() === 59) await wait(61_000);
  const hourIn = (tz) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const zones = ["Etc/GMT", "Etc/GMT-12"]; // twelve hours apart, so their clocks never share an hour
  const lockHour = Math.max(...zones.map(hourIn));
  await db.query("update user_profiles set tonight_lock_enabled = true, tonight_lock_time = $1, last_tonight_lock_date = null where id = 'default-user'", [`${String(lockHour).padStart(2, "0")}:00`]);
  const probes = await Promise.all(
    Array.from({ length: 16 }, async (_, i) => {
      const tz = zones[i % 2];
      const r = await rpc("getTonightLockStatus", [today], tz);
      return { tz, show: (await r.json()).data?.shouldShow, want: hourIn(tz) >= lockHour };
    }),
  );
  const wrong = probes.filter((p) => p.show !== p.want);
  check("sixteen overlapping requests in two zones each read their own clock", wrong.length === 0 && probes.some((p) => p.show) && probes.some((p) => !p.show), JSON.stringify(wrong.slice(0, 3)));
  // The control: one process-wide zone set per request (the old way) gets it wrong; the request's own zone does not.
  const mech = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      `const { withZone, localClock } = await import(${JSON.stringify(`file://${process.cwd()}/src/server/zone.ts`)});
       const zones = ${JSON.stringify(zones)};
       const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
       const h = (z) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
       let env = 0, own = 0;
       await Promise.all(Array.from({ length: 20 }, async (_, i) => { const z = zones[i % 2]; process.env.TZ = z; await sleep(5 + ((i * 7) % 13)); if (new Date().getHours() !== h(z)) env++; }));
       await Promise.all(Array.from({ length: 20 }, (_, i) => withZone(zones[i % 2], async () => { await sleep(5 + ((i * 7) % 13)); if (localClock().hour !== h(zones[i % 2])) own++; })));
       console.log(JSON.stringify({ env, own }));`,
    ],
    { encoding: "utf8" },
  );
  const m = JSON.parse(mech.trim());
  check("control: a process-wide zone mixes requests up (the old way)", m.env > 0, mech.trim());
  check("and the request's own zone never does", m.own === 0, mech.trim());

  // ── Photos: kept by the browser only if it asks first ──
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
  const form = new FormData();
  form.append("file", new Blob([jpeg], { type: "image/jpeg" }), "t.jpg");
  form.append("prefix", "sessions");
  const up = await fetch(`${BASE}/api/artefacts`, { method: "POST", headers: { origin: BASE, cookie }, body: form });
  uploaded = up.ok ? (await up.json()).url : null;
  const got = uploaded ? await fetch(`${BASE}${uploaded}`, { headers: { cookie } }) : null;
  const etag = got?.headers.get("etag");
  check("a photo comes back marked no-cache, with a version tag", got?.status === 200 && got.headers.get("cache-control") === "private, no-cache" && Boolean(etag), `${got?.status} ${got?.headers.get("cache-control")} ${etag}`);
  const again = uploaded ? await fetch(`${BASE}${uploaded}`, { headers: { cookie, "if-none-match": etag } }) : null;
  check("asked again by a signed-in device, it is a 304", again?.status === 304, again?.status);

  // ── Sign-out says so when it fails, and leaves only when it worked ──
  await code("WX78-YZ90");
  const browserCookie = cookieOf(await pair("WX78-YZ90", "10.0.0.9", "Browser"));
  browser = await webkit.launch();
  // Every page, signed in, in Safari's engine and Chrome's: no data request may be refused.
  const walkCookie = cookie.split("=")[1];
  for (const [name, engine] of [["webkit", webkit], ["chrome", chromium]]) {
    const b = name === "webkit" ? browser : await engine.launch({ channel: "chrome" }); // the installed Chrome
    const c = await b.newContext({ viewport: { width: 390, height: 844 } });
    await c.addCookies([{ name: "siege_session", value: walkCookie, url: BASE }]);
    const pg2 = await c.newPage();
    const refused = [];
    const thrown = [];
    pg2.on("response", async (s) => {
      if (s.url().includes("/api/") && s.status() >= 400) refused.push(`${new URL(pg2.url()).pathname} ${s.status()} ${(s.request().postData() ?? "").slice(0, 40)}`);
    });
    pg2.on("pageerror", (e) => thrown.push(e.message));
    for (const path of ["/", "/schedule", "/nutrition", "/mind", "/progress", "/settings", "/coach"]) {
      await pg2.goto(`${BASE}${path}`, { waitUntil: "networkidle" }).catch((e) => thrown.push(`${path}: ${e.message}`));
      await wait(400);
    }
    check(`${name}: every page loads with no data request refused and no script error`, refused.length === 0 && thrown.length === 0, [...refused, ...thrown].slice(0, 4).join(" | "));
    await c.close();
    if (b !== browser) await b.close();
  }
  // Service workers off for this context, so the test can stand in for the server's answer.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  await ctx.addCookies([{ name: "siege_session", value: browserCookie.split("=")[1], url: BASE }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The only POST this page makes here is the sign-out (WebKit does not expose a fetch body to the route).
  const outs = [];
  await page.route("**/api/auth/devices", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    outs.push(route.request().url());
    return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign out" }).click();
  await wait(1200);
  const alert = await page.getByRole("alert").filter({ hasText: /signed out/i }).first().textContent({ timeout: 3000 }).catch(() => "");
  check("a failed sign-out stays put and says so", outs.length === 1 && page.url().endsWith("/settings") && /not signed out/i.test(alert ?? ""), `${outs.length} ${page.url()} ${alert}`);
  const revokedBefore = (await fetch(`${BASE}/api/data`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: browserCookie }, body: JSON.stringify({ fn: "getUserProfile", args: [] }) })).status;
  await page.unroute("**/api/auth/devices");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/pair/, { timeout: 10_000 }).catch(() => {});
  const revokedAfter = (await fetch(`${BASE}/api/data`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: browserCookie }, body: JSON.stringify({ fn: "getUserProfile", args: [] }) })).status;
  check("a sign-out that works goes to the sign-in page, and the session is over", revokedBefore === 200 && page.url().includes("/pair") && revokedAfter === 401, `${revokedBefore} ${page.url()} ${revokedAfter}`);
  const cached = uploaded ? await fetch(`${BASE}${uploaded}`, { headers: { cookie: browserCookie, "if-none-match": etag } }) : null;
  check("a signed-out device asking for a photo it saw gets a 401, not a 304", cached?.status === 401, cached?.status);

  // ── Setup links: a damaged one is explained; the file is private from its first byte ──
  await page.goto("about:blank");
  await page.goto(`${BASE}/pair#%`, { waitUntil: "networkidle" });
  const damaged = await page.getByRole("alert").first().textContent().catch(() => "");
  check("a damaged setup link is explained, the page still works", errors.length === 0 && /damaged/i.test(damaged ?? "") && (await page.locator("input").first().isEnabled()), `${errors.join("; ")} ${damaged}`);
  // A directory of the test's own: the real ~/.config/siege is never touched.
  const dir = mkdtempSync(`${tmpdir()}/siege-link-`);
  execFileSync(process.execPath, ["scripts/pair-link.mjs", BASE], { env: { ...process.env, DATABASE_URL: DB, SIEGE_CONFIG_DIR: dir }, encoding: "utf8" });
  const mode = statSync(`${dir}/pair-link.txt`).mode & 0o777;
  check("the setup-link file is readable by its owner only, with no temporary file left", mode === 0o600 && !readdirSync(dir).some((f) => f.endsWith(".tmp")), mode.toString(8));
  const link = readFileSync(`${dir}/pair-link.txt`, "utf8").trim();
  const fresh = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p2 = await fresh.newPage();
  await p2.goto(link);
  await p2.waitForURL((u) => !u.pathname.startsWith("/pair"), { timeout: 15_000 }).catch(() => {});
  check("the setup link signs a fresh browser in", !new URL(p2.url()).pathname.startsWith("/pair"), new URL(p2.url()).pathname);
  rmSync(dir, { recursive: true, force: true });

  // ── The coach: a hard monthly limit, every attempt counted, a bounded call, and recovery ──
  await db.query("update user_profiles set coach_enabled = true, coach_cap_cents = 40 where id = 'default-user'");
  const [threads0, usage0, asks0] = [await count("coach_thread"), await count("coach_usage"), stub.requests.length];
  const capped = await ask("What's my plan today?");
  const cappedBody = await capped.json().catch(() => ({}));
  check("with $0.40 left (below any question's worst case), a question that could cost more is refused before anything is sent", capped.status === 402 && /past its coach limit/.test(cappedBody.error ?? "") && stub.requests.length === asks0, `${capped.status} ${cappedBody.error}`);
  check("and leaves nothing behind", (await count("coach_thread")) === threads0 && (await count("coach_usage")) === usage0);
  await db.query("update user_profiles set coach_cap_cents = 1000 where id = 'default-user'");

  stub.mode = "fallback";
  stub.delay = 1500;
  const r1 = await ask("What's my plan today?");
  const held = (await db.query("select cost_micros from coach_usage where ok is null")).rows;
  const ev1 = await events(r1);
  const threadId = ev1.find((e) => e.t === "thread")?.id;
  const sent = stub.requests.at(-1);
  const t = (await db.query("select system from coach_thread where id = $1", [threadId])).rows[0];
  const rows = (await db.query("select role, content from coach_message where thread_id = $1 and note is distinct from 'unanswered' and role <> 'assistant' order by seq", [threadId])).rows;
  const bytes = Buffer.byteLength(JSON.stringify(t.system)) + Buffer.byteLength(JSON.stringify(rows));
  const expected = Math.ceil((bytes + 4000) * 5 + 8000 * 20) + Math.ceil((bytes + 4000 + 8000) * 6.25 + 8000 * 25);
  check("while it answers, the question holds its worst case: Opus 5.5, then the dearest fallback reading its partial text", held.length === 1 && Number(held[0].cost_micros) === expected, `${held.map((h) => h.cost_micros)} vs ${expected}`);
  check("the call asks for 8,000 tokens at most, with default fallbacks", sent?.body.max_tokens === 8000 && sent?.body.fallbacks === "default" && /server-side-fallback/.test(sent?.headers["anthropic-beta"] ?? ""), `${sent?.body.max_tokens} ${sent?.body.fallbacks}`);
  const u1 = await lastUsage();
  check("a fallback answer is billed for both attempts, each at its own price ($0.024, not $0.010)", ev1.some((e) => e.t === "done") && Number(u1.cost_micros) === 24000 && u1.ok === true, `${u1.cost_micros} ${u1.ok}`);
  stub.delay = 0;

  stub.mode = "busy";
  const n0 = stub.requests.length;
  const ev2 = await events(await ask("And tomorrow?", threadId));
  const u2 = await lastUsage();
  const set2 = (await db.query("select note from coach_message where thread_id = $1 order by seq desc limit 1", [threadId])).rows[0];
  check("Claude busy: one attempt, no retry, nothing charged, the question set aside", stub.requests.length === n0 + 1 && ev2.some((e) => e.t === "error") && Number(u2.cost_micros) === 0 && u2.ok === false && set2.note === "unanswered", `${stub.requests.length - n0} ${u2.cost_micros} ${set2.note}`);

  stub.mode = "break";
  stub.delay = 1500;
  const r3 = await ask("Review my last workout.", threadId);
  const reserved3 = (await db.query("select cost_micros from coach_usage where ok is null")).rows[0]?.cost_micros;
  const ev3 = await events(r3);
  await wait(500);
  const u3 = await lastUsage();
  check("a stream cut after text keeps its reservation, marked as such", ev3.some((e) => e.t === "text") && ev3.some((e) => e.t === "error") && u3.ok === false && Number(u3.cost_micros) === Number(reserved3) && /reserved cost is kept/.test(u3.note ?? ""), `${u3.cost_micros} ${reserved3} ${u3.note}`);

  stub.mode = "think-break";
  const r3b = await ask("And my food?", threadId);
  const reserved3b = (await db.query("select cost_micros from coach_usage where ok is null")).rows[0]?.cost_micros;
  const ev3b = await events(r3b);
  await wait(500);
  const u3b = await lastUsage();
  check("a stream cut after thinking, before any text, keeps its reservation too", !ev3b.some((e) => e.t === "text") && ev3b.some((e) => e.t === "error") && u3b.ok === false && Number(u3b.cost_micros) === Number(reserved3b) && Number(reserved3b) > 0, `${u3b.cost_micros} ${reserved3b}`);

  // A function stopped mid-answer: its question dangles, the thread is still marked busy, the reservation unsettled.
  stub.mode = "ok";
  stub.delay = 0;
  const seq = Number((await db.query("select max(seq)::int as n from coach_message where thread_id = $1", [threadId])).rows[0].n);
  await db.query("insert into coach_message (thread_id, seq, role, content) values ($1, $2, 'user', $3::jsonb)", [threadId, seq + 1, JSON.stringify([{ type: "text", text: "Asked." }, { type: "text", text: "DANGLING QUESTION" }])]);
  await db.query("update coach_thread set busy_until = now() - interval '1 minute' where id = $1", [threadId]);
  const stale = (await db.query("insert into coach_usage (model, cost_micros, ok, created_at) values ('claude-opus-5-5', 650000, null, now() - interval '20 minutes') returning id")).rows[0].id;
  const ev4 = await events(await ask("How's my week?", threadId));
  const sent4 = stub.requests.at(-1).body.messages;
  const dangling = (await db.query("select note from coach_message where thread_id = $1 and seq = $2", [threadId, seq + 1])).rows[0];
  const staleRow = (await db.query("select ok, error from coach_usage where id = $1", [stale])).rows[0];
  check("after a stopped turn: the dangling question is set aside, not sent", ev4.some((e) => e.t === "done") && dangling.note === "unanswered" && !JSON.stringify(sent4).includes("DANGLING QUESTION"), dangling.note);
  check("the current record is sent again", sent4.some((x) => x.role === "system" && String(x.content).startsWith("His record has changed")), sent4.map((x) => x.role).join(","));
  check("and the unsettled reservation is marked abandoned, its cost kept", staleRow.ok === false && staleRow.error === "abandoned");

  await db.query("insert into coach_message (thread_id, seq, role, content) values ($1, (select max(seq) + 1 from coach_message where thread_id = $1), 'user', $2::jsonb)", [threadId, JSON.stringify([{ type: "text", text: "x".repeat(130_000) }])]);
  const long = await ask("One more?", threadId);
  check("a conversation that has grown too long asks for a new one", long.status === 413, long.status);

  check("the server stayed up", (await fetch(`${BASE}/pair`)).status === 200);
} catch (e) {
  check("the run finished", false, e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e);
} finally {
  await browser?.close().catch(() => {});
  await db.query("drop trigger if exists siege_test_fail on device_session").catch(() => {});
  await db.query("update user_profiles set coach_enabled = $1, coach_cap_cents = $2, tonight_lock_enabled = $3, tonight_lock_time = $4, last_tonight_lock_date = $5 where id = 'default-user'", [
    savedProfile.coach_enabled,
    savedProfile.coach_cap_cents,
    savedProfile.tonight_lock_enabled,
    savedProfile.tonight_lock_time,
    savedProfile.last_tonight_lock_date,
  ]).catch(() => {});
  await db.end().catch(() => {});
  if (uploaded) {
    const env = readFileSync(".env.local", "utf8").match(/^BLOB_READ_WRITE_TOKEN=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
    const { list } = createRequire(`${process.cwd()}/package.json`)("@vercel/blob");
    const { blobs } = await list({ prefix: `artefacts/${uploaded.split("/api/artefacts/")[1]}`, token: env });
    if (blobs.length) await del(blobs.map((b) => b.url), { token: env });
    out(`test photo removed: ${blobs.length}`);
  }
  stopServer("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  stopServer("SIGKILL");
  server.close();
  // The stand-in trigger's failure prints as a multi-line database error; anything else is unexpected.
  const errs = serverLog.split("\n").filter((l) => /error|unhandled/i.test(l) && !/stand-in failure|severity: 'ERROR'|Not a push endpoint|could not answer|did not answer|busy/i.test(l));
  out(`server log, unexpected errors: ${errs.length ? errs.slice(0, 5).join(" | ") : "none"}`);
  out(`${results.filter(Boolean).length}/${results.length} passed`);
  writeFileSync(LOG, lines.join("\n"));
}
