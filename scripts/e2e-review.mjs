// Sign-in, the review's fixes, and the coach, against a local copy of the database (never production).
// DATABASE_URL=postgresql://... [ANTHROPIC_API_KEY=...] node scripts/e2e-review.mjs   (npm run build first)
// With ANTHROPIC_API_KEY set, one real coach question is asked (a few cents). Output also goes to a log file.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit, chromium } = req("playwright-core");
const pg = req("pg");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3243;
const BASE = `http://localhost:${PORT}`;
const LOG = `${tmpdir()}/siege-e2e-review.log`;
const lines = [];
const out = (s) => {
  lines.push(s);
  console.log(s);
};
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  out(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 220)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let serverLog = "";
const app = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], { env: { ...process.env, DATABASE_URL: DB }, stdio: ["ignore", "pipe", "pipe"], detached: true }); // own process group: the CLI and its server go together

// Stops the whole group (the CLI and the server it starts). Also on any exit, so a crash leaves nothing running.
const stopServer = (sig) => {
  try {
    process.kill(-app.pid, sig);
  } catch {}
};
process.on("exit", () => stopServer("SIGKILL"));
// Signals do not run exit handlers, and the server's own group no longer receives a terminal's Ctrl-C.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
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
const code = (c) => db.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '10 minutes')", [createHash("sha256").update(c.replace("-", "")).digest("base64url")]);
const pair = (c, origin = BASE) => fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ code: c, label: "Test device" }) });
let cookie = "";
const rpc = (fn, args, extra = {}) => fetch(`${BASE}/api/data`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": "Africa/Lagos", cookie, ...extra }, body: JSON.stringify({ fn, args }) });
const call = async (fn, ...args) => {
  const r = await rpc(fn, args);
  const j = await r.json();
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${j.error}`);
  return j.data;
};
const savedProfile = (await db.query("select * from user_profiles where id = 'default-user'")).rows[0];
try {
  // ── Sign-in ──
  check("with no session, data is refused", (await rpc("getUserProfile", [])).status === 401);
  const page = await fetch(`${BASE}/`, { redirect: "manual" });
  check("with no session, a page sends you to sign in", page.status === 307 && page.headers.get("location")?.endsWith("/pair"), `${page.status} ${page.headers.get("location")}`);
  check("with no session, a photo is refused", (await fetch(`${BASE}/api/artefacts/sessions/00000000-0000-0000-0000-000000000000.jpg`)).status === 401);
  check("with no session, the coach is refused", (await fetch(`${BASE}/api/coach`)).status === 401);
  check("a wrong code is refused", (await pair("ZZZZ-ZZZZ")).status === 401);
  await code("AB12-CD34");
  check("a code from another site is refused", (await pair("AB12-CD34", "https://evil.example")).status === 403);
  const ok = await pair("ab12 cd34");
  cookie = (ok.headers.get("set-cookie") ?? "").split(";")[0];
  check("the right code, typed loosely, signs the device in with a session cookie", ok.status === 200 && /^siege_session=[A-Za-z0-9_-]{43}$/.test(cookie), `${ok.status} ${cookie.slice(0, 16)}`);
  check("and works only once", (await pair("AB12-CD34")).status === 401);
  check("signed in, data comes back", (await rpc("getUserProfile", [])).status === 200);
  const many = [];
  for (let i = 0; i < 12; i++) many.push((await pair("QQQQ-QQQQ")).status);
  check("ten wrong codes from one address, and it stops answering", many.slice(-2).every((s) => s === 429), many.join(","));
  await db.query("delete from auth_failure");
  // A second device, then removed from the first: it is signed out at once.
  await code("EF56-GH78");
  const second = ((await pair("EF56-GH78")).headers.get("set-cookie") ?? "").split(";")[0];
  const devices = await (await fetch(`${BASE}/api/auth/devices`, { headers: { cookie } })).json();
  const other = devices.devices.find((d) => !d.current);
  await fetch(`${BASE}/api/auth/devices`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify({ action: "remove", id: other.id }) });
  check("a device removed in Settings is signed out at once", (await rpc("getUserProfile", [], { cookie: second })).status === 401 && (await rpc("getUserProfile", [])).status === 200);
  const mk = await (await fetch(`${BASE}/api/auth/devices`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify({ action: "code" }) })).json();
  check("Add a device makes a code that works once", /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(mk.code) && (await pair(mk.code)).status === 200 && (await pair(mk.code)).status === 401, mk.code?.replace(/./g, "x"));

  // ── Writes are taken in turn ──
  await call("getOrCreateDailyLog", today);
  const before = (await call("getOrCreateDailyLog", today)).meals.length;
  await Promise.all([1, 2, 3, 4, 5].map((i) => call("addMeal", today, { name: `Race ${i}`, calories: 100 + i, source: "manual" })));
  const afterRace = (await call("getOrCreateDailyLog", today)).meals;
  check("five meals saved at the same moment are all kept", afterRace.length === before + 5 && [1, 2, 3, 4, 5].every((i) => afterRace.some((m) => m.name === `Race ${i}`)), `${afterRace.length - before} of 5`);
  for (const m of afterRace.filter((x) => x.name.startsWith("Race "))) await call("deleteMeal", today, m.id);

  // ── Arguments are checked ──
  check("a weight of 0 is refused", (await rpc("logWeight", [today, 0])).status === 400);
  check("a meal with negative calories is refused", (await rpc("addMeal", [today, { name: "x", calories: -5 }])).status === 400);
  check("a malformed date is refused", (await rpc("toggleFruit", ["16/11/2026"])).status === 400);
  const strip = await rpc("updateUserProfile", [{ tonight_lock_time: "21:00", id: "hijack" }]);
  check("unknown profile fields are dropped, not written", strip.status === 200 && (await db.query("select count(*)::int as n from user_profiles where id = 'default-user'")).rows[0].n === 1);

  // ── An exercise is done when every set is ──
  const set = (n, done) => ({ set: n, load: 15, reps: 10, done, ts: new Date().toISOString() });
  let log = await call("upsertSet", today, "Goblet Squat", 0, set(1, true), 4);
  check("one set of four done is not the exercise done", !log.completed_exercises.includes("Goblet Squat"));
  for (let i = 1; i < 4; i++) log = await call("upsertSet", today, "Goblet Squat", i, set(i + 1, true), 4);
  check("four of four done is", log.completed_exercises.includes("Goblet Squat"));
  log = await call("upsertSet", today, "Goblet Squat", 3, set(4, false), 4);
  check("and unticking one undoes it", !log.completed_exercises.includes("Goblet Squat"));

  // ── The Mind timer keeps the minutes ──
  await call("getOrCreateMindLog", today);
  await call("addMindEntry", today, { blockId: "e2e-block", blockTitle: "E2E block", category: "drawing", plannedMinutes: 45 });
  await call("startMindTimer", today, "e2e-block");
  await db.query("update mind_logs set timer_started_at = $2 where date = $1", [today, new Date(Date.now() - 30 * 60000).toISOString()]);
  const stopped = await call("stopMindTimer", today);
  const entry = stopped.entries.find((e) => e.blockId === "e2e-block");
  check("stopping the timer after 30 minutes keeps 30 minutes on the block", entry?.actualMinutes === 30 && stopped.active_block_id === null, `${entry?.actualMinutes} min`);

  // ── Today's targets follow the profile until something is eaten ──
  const snap1 = (await call("getOrCreateNutritionSummary", today)).tdee_snapshot;
  await call("updateUserProfile", { weight_kg: 120 });
  const snap2 = (await call("getOrCreateNutritionSummary", today)).tdee_snapshot;
  check("a corrected weight before any meal recomputes today's maintenance", snap2 < snap1, `${snap1} -> ${snap2}`);
  await call("addMeal", today, { name: "Lunch", calories: 600, source: "manual", proteinG: 40 });
  await call("updateUserProfile", { weight_kg: 125 });
  const snap3 = (await call("getOrCreateNutritionSummary", today)).tdee_snapshot;
  check("once a meal is logged, the day's numbers stay put", snap3 === snap2, `${snap2} -> ${snap3}`);
  const weighed = await call("logWeight", today, 118.4);
  const prof = await call("getUserProfile");
  check("a weigh-in becomes the profile's weight", weighed.weight_kg === 118.4 && prof.weight_kg === 118, `${prof.weight_kg}`);
  const photo = await call("addMeal", today, { name: "Photo plate", calories: 500, source: "photo_ai", photoAnalysis: { detectedItems: [{ name: "rice", confidence: 0.9, portionUnit: "g", portionValue: 200, calories: 260, proteinG: 5 }, { name: "chicken", confidence: 0.9, portionUnit: "g", portionValue: 150, calories: 240, proteinG: 35 }], totalCalories: 500, estimationQualityScore: 0.8 } });
  check("a photo meal keeps its protein whichever screen logged it", photo.meals.find((m) => m.name === "Photo plate")?.proteinG === 40);

  // ── The coach ──
  const state = await (await fetch(`${BASE}/api/coach`, { headers: { cookie, "x-tz": "Africa/Lagos" } })).json();
  check("the coach reports its state and this month's spending", typeof state.state?.spentMicros === "number" && state.state.capCents === 1000, JSON.stringify(state.state));
  await db.query("update user_profiles set coach_enabled = false where id = 'default-user'");
  const offR = await fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify({ text: "hello" }) });
  check("off, it sends nothing", offR.status === 409 || offR.status === 503, offR.status);
  await db.query("update user_profiles set coach_enabled = true, coach_cap_cents = 0 where id = 'default-user'");
  const capR = await fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify({ text: "hello" }) });
  check("at the month's limit, it sends nothing", capR.status === 402 || capR.status === 503, capR.status);
  await db.query("update user_profiles set coach_cap_cents = 1000 where id = 'default-user'");
  if (process.env.ANTHROPIC_API_KEY) {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie, "x-tz": "Africa/Lagos" }, body: JSON.stringify({ text: "What's my plan today? Give me today's lifts with the loads to use, and what's left of my food and protein." }) });
    const text = await res.text();
    const events = text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const answer = events.filter((e) => e.t === "text").map((e) => e.d).join("");
    const done = events.find((e) => e.t === "done");
    check("a real question streams an answer", res.status === 200 && done && answer.length > 40, `${Math.round((Date.now() - t0) / 1000)}s, ${answer.length} chars, ${done ? `$${(done.cost / 1e6).toFixed(3)}` : events.find((e) => e.t === "error")?.message}`);
    check("the answer uses his record (names a lift from today's plan or the protein left)", /goblet|squat|lunge|deadlift|calf|row|press|protein|kcal|walk/i.test(answer), answer.slice(0, 120).replace(/\n/g, " "));
    check("and writes without em dashes", !answer.includes("—"));
    out(`COACH SAID: ${answer.slice(0, 600).replace(/\n/g, " / ")}`);
    const usage = (await db.query("select cost_micros, ok from coach_usage order by created_at desc limit 1")).rows[0];
    check("the call is settled to what it cost, not the reservation", usage?.ok === true && usage.cost_micros > 0 && usage.cost_micros < 650000, JSON.stringify(usage));
    const thread = events.find((e) => e.t === "thread");
    const view = await (await fetch(`${BASE}/api/coach?t=${thread.id}`, { headers: { cookie } })).json();
    check("the conversation is stored, question and answer", view.messages?.length === 2 && view.messages[0].role === "user" && view.messages[1].role === "assistant", view.messages?.length);
    // A follow-up after the record has changed: the newer record rides after the question, as a system message.
    await call("updateWater", today, 3);
    const res2 = await fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie, "x-tz": "Africa/Lagos" }, body: JSON.stringify({ threadId: thread.id, text: "How many bottles of water have I logged today, going by my record?" }) });
    const ev2 = (await res2.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const a2 = ev2.filter((e) => e.t === "text").map((e) => e.d).join("");
    const sys = (await db.query("select count(*)::int as n from coach_message where thread_id = $1 and role = 'system' and note is distinct from 'unanswered'", [thread.id])).rows[0].n;
    check("a follow-up after the record changed: the newer record is sent, and the answer uses it", res2.status === 200 && ev2.some((e) => e.t === "done") && sys === 1 && /\b3\b|three/i.test(a2), `${res2.status} system=${sys} ${(ev2.find((e) => e.t === "error")?.message ?? a2).slice(0, 140).replace(/\n/g, " ")}`);
  } else out("SKIP  a real coach question (no ANTHROPIC_API_KEY)");

  // ── Screens: signed in, both engines, phone width ──
  for (const [name, eng, opts] of [["webkit", webkit, {}], ["chrome", chromium, { channel: "chrome" }]]) {
    const b = await eng.launch(opts);
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Africa/Lagos" });
    await ctx.addCookies([{ name: "siege_session", value: cookie.split("=")[1], domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
    for (const path of ["/", "/coach", "/schedule", "/progress", "/settings"]) {
      const p = await ctx.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
      await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" }).catch(() => {});
      await wait(500);
      const info = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth, text: document.body.innerText }));
      const extra =
        path === "/progress" ? !/The line broke/.test(info.text) : path === "/schedule" ? /Sprint not started/.test(info.text) : path === "/coach" ? (process.env.ANTHROPIC_API_KEY ? /Today's call/.test(info.text) : /not connected/i.test(info.text)) : path === "/settings" ? /devices/i.test(info.text) && /coach/i.test(info.text) : true;
      check(`${name} ${path}: renders, no errors, fits the screen${path === "/progress" ? ", no verdict before Day 1" : path === "/schedule" ? ", says the sprint has not started" : ""}`, !errors.length && info.sw <= info.vw && extra, `${errors[0] ?? ""} ${info.sw}/${info.vw}`);
      if (name === "chrome") await p.screenshot({ path: `${tmpdir()}/siege-${path === "/" ? "home" : path.slice(1)}-after.png`, fullPage: true });
      await p.close();
    }
    const anon = await b.newContext({ viewport: { width: 390, height: 844 } });
    const pp = await anon.newPage();
    await pp.goto(`${BASE}/`);
    check(`${name}: a signed-out device lands on the sign-in page, with no nav`, new URL(pp.url()).pathname === "/pair" && (await pp.locator("nav").count()) === 0 && /Sign in this device/.test(await pp.textContent("body")));
    await b.close();
  }
} catch (e) {
  results.push(false);
  out(`FAIL  the run stopped: ${e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e}`);
} finally {
  await db.query("update user_profiles set weight_kg = $1, coach_enabled = true, coach_cap_cents = 1000, tonight_lock_time = $2 where id = 'default-user'", [savedProfile.weight_kg, savedProfile.tonight_lock_time]);
  await db.end();
  // A server still writing after this script exits would find its output pipe closed and spin on the
  // broken-pipe errors; so it is stopped, and killed if it does not stop.
  stopServer("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  stopServer("SIGKILL");
  const failed = results.filter((r) => !r).length;
  out(`${results.length - failed}/${results.length} passed`);
  const errs = (serverLog.match(/\[siege\][^\n]*/g) ?? []).slice(-6);
  if (errs.length) out(`server log: ${errs.join(" | ")}`);
  writeFileSync(LOG, `${lines.join("\n")}\n\n--- server ---\n${serverLog}`);
  console.log(`full log: ${LOG}`);
  process.exit(failed ? 1 : 0);
}
