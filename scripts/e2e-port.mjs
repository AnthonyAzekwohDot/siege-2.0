// Siege after the move to Neon: every page in Safari's engine and Chrome at phone width, every data
// function through /api/data, photo upload and serving, and the guards. Runs `next start` on :3240
// against a database you name (never production): DATABASE_URL=postgresql://... node scripts/e2e-port.mjs
// Run `npm run build` first. Uses playwright-core and pg from ~/dev/atelier.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit, chromium } = req("playwright-core");
const pg = req("pg");
const sreq = createRequire(import.meta.url);
const { del, list } = sreq("@vercel/blob");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3240;
const BASE = `http://localhost:${PORT}`;
const blobToken = readFileSync(".env.local", "utf8").match(/^BLOB_READ_WRITE_TOKEN=(.*)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 200)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let log = "";
// A key OpenAI will refuse: the food route then reaches the rate limiter, records the call, and fails safely.
const app = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], { env: { ...process.env, DATABASE_URL: DB, OPENAI_API_KEY: "sk-test-not-a-real-key" }, stdio: ["ignore", "pipe", "pipe"], detached: true }); // own process group: the CLI and its server go together

// Stops the whole group (the CLI and the server it starts). Also on any exit, so a crash leaves nothing running.
const stopServer = (sig) => {
  try {
    process.kill(-app.pid, sig);
  } catch {}
};
process.on("exit", () => stopServer("SIGKILL"));
// Signals do not run exit handlers, and the server's own group no longer receives a terminal's Ctrl-C.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
app.stdout.on("data", (d) => (log += d));
app.stderr.on("data", (d) => (log += d));
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(BASE)).status < 500) break;
  } catch {}
  await wait(500);
}
const db = new pg.Client({ connectionString: DB });
await db.connect();
// Sign in, as a device would since 16 Nov 2026: a code, then the session cookie on every request.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const pairCode = Array.from({ length: 8 }, () => ALPHABET[Math.floor(Math.random() * 32)]).join("");
await db.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '10 minutes')", [createHash("sha256").update(pairCode).digest("base64url")]);
const paired = await fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ code: pairCode, label: "e2e-port" }) });
const cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0];
if (!cookie.startsWith("siege_session=")) throw new Error(`could not sign in: ${paired.status}`);
const uploaded = [];
try {
  await (async () => {
  // The guards.
  const rpc = (fn, args, headers = {}) => fetch(`${BASE}/api/data`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": "Africa/Lagos", cookie, ...headers }, body: JSON.stringify({ fn, args }) });
  check("a request from another site is refused", (await rpc("getUserProfile", [], { origin: "https://evil.example" })).status === 403);
  check("a function that is not on the list is refused", (await rpc("constructor", [])).status === 400);

  // Every read the app makes, against the imported data.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const call = async (fn, ...args) => {
    const r = await rpc(fn, args);
    const j = await r.json();
    if (!r.ok) throw new Error(`${fn}: ${r.status} ${j.error}`);
    return j.data;
  };
  const profile = await call("getUserProfile");
  check("the profile comes back as it was", profile?.id === "default-user" && typeof profile.weight_kg === "number", JSON.stringify({ weight: profile?.weight_kg, sprint: profile?.sprint_start_date }));
  const logs = await call("getAllLogs");
  check("all twelve daily logs come back, newest first", logs.length === 12 && logs[0].date >= logs[11].date, logs.map((l) => l.date).slice(0, 3).join(","));
  const mind = await call("getAllMindLogs");
  check("all nine mind logs come back", mind.length === 9);
  const weights = await call("getWeightHistory", 3650);
  check("weight history reads only logged weights, oldest first", weights.every((w) => typeof w.weight_kg === "number") && weights.every((w, i) => i === 0 || weights[i - 1].date <= w.date), `${weights.length} weights`);
  const summaries = await call("getNutritionSummaries", 3650);
  check("nutrition summaries come back", summaries.length === 11);

  // Writes, then read back.
  const created = await call("getOrCreateDailyLog", today);
  check("today's log is made once, with defaults", created.date === today && created.steps_goal === 15000);
  const again = await call("getOrCreateDailyLog", today);
  check("asking again returns the same row", again.id === created.id);
  const withMeal = await call("addMeal", today, { name: "Test eggs", calories: 210, source: "manual", proteinG: 18 });
  const meal = withMeal.meals.find((m) => m.name === "Test eggs");
  check("a meal is added, as JSON inside the row", meal && meal.calories === 210 && typeof meal.id === "string");
  const afterDelete = await call("deleteMeal", today, meal.id);
  check("and deleted", !afterDelete.meals.some((m) => m.id === meal.id));
  const water = await call("updateWater", today, 4);
  check("water updates", water.water_bottles === 4);
  const walked = await call("toggleMorningWalk", today);
  const exertions = (await call("getOrCreateNutritionSummary", today)).exertions;
  check("a walk toggles and is counted as exertion once", walked.morning_walk_completed === true && exertions.filter((e) => e.label === "Morning Walk").length === 1, exertions.map((e) => e.label).join(","));
  await call("toggleMorningWalk", today);
  const weighed = await call("logWeight", today, 140.5);
  check("a weight is logged, as a number", weighed.weight_kg === 140.5);
  const weights2 = await call("getWeightHistory", 3650);
  check("and appears in the weight history", weights2.some((w) => w.date === today && w.weight_kg === 140.5), `${weights2.length} weights`);
  const set = await call("upsertSet", today, "Goblet Squat", 0, { set: 1, load: 16, reps: 10, done: true, ts: new Date().toISOString() });
  check("a set is logged", JSON.stringify(set?.exercise_logs ?? {}).includes("Goblet Squat"), JSON.stringify(set?.exercise_logs ?? {}).slice(0, 80));
  const history = await call("getExerciseHistory", "Goblet Squat", 30);
  check("and appears in the lift's history", history.some((s) => s.date === today), `${history.length} sessions`);
  const mlog = await call("getOrCreateMindLog", today);
  const entry = await call("addMindEntry", today, { blockId: "b1", blockTitle: "Test block", category: "drawing", plannedMinutes: 30 });
  check("a mind entry is added", mlog.date === today && entry.entries.some((e) => e.blockTitle === "Test block"));
  const timer = await call("startMindTimer", today, "b1");
  check("the mind timer starts with a time", timer.active_block_id === "b1" && typeof timer.timer_started_at === "string");
  await call("stopMindTimer", today);
  const insight = await call("generateInsight", today);
  check("the insight engine runs on the server", insight === null || typeof insight.message === "string", insight ? insight.message.slice(0, 60) : "none today");
  const tonight = await call("getTonightLockStatus", today);
  check("the tonight check-in reads", typeof tonight === "object");
  const updated = await call("updateUserProfile", { tonight_lock_time: "20:30" });
  check("the profile updates", updated.tonight_lock_time === "20:30");
  await call("updateUserProfile", { tonight_lock_time: profile.tonight_lock_time });
  await call("savePushSubscription", "https://fcm.googleapis.com/fcm/send/test-endpoint", "B".repeat(87), "a".repeat(22));
  const subs = (await db.query("select count(*)::int as n from push_subscriptions")).rows[0].n;
  await call("deletePushSubscription", "https://fcm.googleapis.com/fcm/send/test-endpoint");
  const subsAfter = (await db.query("select count(*)::int as n from push_subscriptions")).rows[0].n;
  check("a push subscription saves and deletes", subs === 1 && subsAfter === 0);
  check("a bad push endpoint is refused", (await rpc("savePushSubscription", ["http://evil.example/x", "B".repeat(87), "a".repeat(22)])).status === 400);

  // The rate limiter counts through the server database (the OpenAI call itself fails without a key here).
  const before = (await db.query("select count(*)::int as n from ai_usage")).rows[0].n;
  const food = await fetch(`${BASE}/api/analyze-food`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie }, body: JSON.stringify({ imageBase64: "/9j/4AAQSkZJRgABAQAAAQABAAD" }) });
  const afterAi = (await db.query("select count(*)::int as n from ai_usage")).rows[0].n;
  check("the AI rate limiter counts through the server database and records the call", afterAi === before + 1 && food.status >= 400, `${before} -> ${afterAi}, route answered ${food.status}`);

  // A photo: shrunk on the device, kept privately, served back by the app.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "photo");
  form.append("prefix", "sessions");
  const up = await fetch(`${BASE}/api/artefacts`, { method: "POST", body: form, headers: { origin: BASE, cookie } });
  const upJ = await up.json();
  if (upJ.url) uploaded.push(upJ.url);
  check("a photo is accepted and given an address on the app", up.status === 200 && /^\/api\/artefacts\/sessions\/[0-9a-f-]{36}\.png$/.test(upJ.url ?? ""), upJ.url ?? upJ.error);
  const shown = await fetch(`${BASE}${upJ.url}`, { headers: { cookie } });
  const bytes = Buffer.from(await shown.arrayBuffer());
  check("and served back, byte for byte", shown.status === 200 && shown.headers.get("content-type") === "image/png" && bytes.equals(png), `${shown.status} ${shown.headers.get("content-type")}`);
  check("an address outside the photo store is not served", (await fetch(`${BASE}/api/artefacts/..%2F..%2Fsecret`, { headers: { cookie } })).status === 404);
  const cross = await fetch(`${BASE}/api/artefacts`, { method: "POST", body: form, headers: { origin: "https://evil.example", cookie } });
  check("an upload from another site is refused", cross.status === 403);

  // Every page, both engines, phone width: no errors, the data on screen.
  for (const [name, eng, opts] of [["webkit", webkit, {}], ["chrome", chromium, { channel: "chrome" }]]) {
    const b = await eng.launch(opts);
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Africa/Lagos" });
    await ctx.addCookies([{ name: "siege_session", value: cookie.split("=")[1], domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
    for (const path of ["/", "/nutrition", "/mind", "/progress", "/schedule", "/settings"]) {
      const page = await ctx.newPage();
      const errors = [];
      const failed = [];
      const missing = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
      page.on("console", (m) => m.type() === "error" && !/favicon/i.test(m.location()?.url ?? "") && !/favicon|manifest|serviceWorker|sw\.js/i.test(m.text()) && errors.push(m.text().slice(0, 120)));
      page.on("response", (r) => {
        if (r.url().includes("/api/data") && r.status() !== 200) failed.push(r.status());
        if (r.status() === 404 && !r.url().endsWith("/favicon.ico")) missing.push(new URL(r.url()).pathname);
      });
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }).catch(() => {});
      await wait(600);
      const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth, text: document.body.innerText.length }));
      check(`${name} ${path}: loads its data, no errors, nothing wider than the screen`, !errors.length && !failed.length && fit.sw <= fit.vw && fit.text > 200, `${errors[0] ?? ""} ${missing.join(",")} ${failed.join(",")} ${JSON.stringify(fit)}`);
      await page.close();
    }
    await b.close();
  }
  })().catch((e) => {
    results.push(false);
    console.log(`FAIL  the run stopped: ${e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e}`);
  });
} finally {
  for (const u of uploaded) await del(u.replace(/^\/api\//, ""), { token: blobToken }).catch(() => {});
  const left = blobToken ? (await list({ prefix: "artefacts/", token: blobToken })).blobs.length : -1;
  console.log(`test photos left in the store: ${left}`);
  await db.end();
  // A server still writing after this script exits would find its output pipe closed and spin on the
  // broken-pipe errors; so it is stopped, and killed if it does not stop.
  stopServer("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  stopServer("SIGKILL");
  const failed = results.filter((r) => !r).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  const errs = (log.match(/\[siege\][^\n]*/g) ?? []).slice(-5);
  if (errs.length) console.log("server log:", errs.join(" | "));
  process.exit(failed ? 1 : 0);
}
