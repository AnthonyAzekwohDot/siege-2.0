// Home or gym, end to end, against a local copy of the database and a stand-in for Claude (nothing billed):
// the switch on the Workout page, each plan's lifts keeping their own logs, the place of a trained day
// never moved by a later choice, the review and the coach's record reading the plan of the place, the voice
// script accepting only the day's own plan, and the phone layout at 390 and 320.
// DATABASE_URL=postgresql://... node scripts/e2e-gym.mjs   (npm run build first; a fresh copy each run)
// Runs on any weekday: the screens are driven on this week's Monday (Lower A in both plans).
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit } = req("playwright-core");
const pg = req("pg");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3271;
const STUB = 3270;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS ?? tmpdir();
const TZ = "Africa/Lagos";
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 400)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── The stand-in for Claude: keeps what it was sent, answers a review or a coach turn ──
const stub = { reviews: [], turns: [], scripts: [] };
const server = createServer((rq, res) => {
  let body = "";
  rq.on("data", (d) => (body += d));
  rq.on("end", () => {
    const j = body ? JSON.parse(body) : {};
    if (!rq.url.startsWith("/v1/messages")) {
      res.writeHead(404);
      return res.end("{}");
    }
    const all = JSON.stringify(j);
    let text;
    if (JSON.stringify(j.output_config?.format ?? {}).includes('"verdict"')) {
      stub.reviews.push(all);
      const user = String(j.messages?.[0]?.content ?? "");
      const names = [...user.matchAll(/^(\S[^\n]*?): (?:planned |not in that day's programme)/gm)].map((m) => m[1]);
      text = JSON.stringify({ verdict: "A session logged.", lifts: names.map((n) => ({ name: n, call: "Steady work." })), nextTime: ["Keep the plan."], spoken: "Good work. Keep the plan." });
    } else if (JSON.stringify(j.output_config?.format ?? {}).includes('"exercises"')) {
      // The voice coach's lines for the day: one per lift it was sent.
      const names = [...String(j.messages?.[0]?.content ?? "").matchAll(/^- (.+?): /gm)].map((m) => m[1]);
      stub.scripts.push(names);
      text = JSON.stringify({ exercises: names.map((n) => ({ name: n, line: `${n}. Stand-in line.` })) });
    } else {
      stub.turns.push(all);
      text = "Noted.";
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
  });
});
await new Promise((r) => server.listen(STUB, "127.0.0.1", r));

const app = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], {
  env: { ...process.env, DATABASE_URL: DB, ANTHROPIC_API_KEY: "sk-ant-stand-in", ANTHROPIC_BASE_URL: `http://127.0.0.1:${STUB}`, OPENAI_API_KEY: "sk-stand-in", OPENAI_BASE_URL: `http://127.0.0.1:${STUB}/v1` },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
const stopServer = (sig) => {
  try {
    process.kill(-app.pid, sig);
  } catch {}
};
process.on("exit", () => stopServer("SIGKILL"));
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
const code = [...randomBytes(8)].map((b) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[b % 32]).join("");
await db.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '10 minutes')", [createHash("sha256").update(code).digest("base64url")]);
const paired = await fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ code, label: "Gym test" }) });
const cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0];
const post = (path, body) => fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": TZ, cookie }, body: JSON.stringify(body) });
const data = async (fn, args) => {
  const r = await post("/api/data", { fn, args });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const row = async (date) => (await db.query("select place, exercise_logs from daily_logs where date = $1", [date])).rows[0];
const lastPlace = async () => (await db.query("select training_place from user_profiles where id = 'default-user'")).rows[0]?.training_place;

const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const today = ymd(new Date());
const shift = (s, n) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const dowOf = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const monday = shift(today, -((dowOf(today) + 6) % 7)); // this week's Monday: the one the week strip shows
const tuesday = shift(monday, 1);
const oldMonday = shift(monday, -7);

const browser = await webkit.launch();
let failed = null;
try {
  // The fixture's own state: nothing chosen, the coach on, this week's days not yet made.
  await db.query("update user_profiles set training_place = null, coach_enabled = true where id = 'default-user'");
  await db.query("delete from daily_logs where date >= $1", [oldMonday]);
  await db.query("delete from session_review where day >= $1", [oldMonday]);
  const old = (await db.query("select count(*)::int as n, count(*) filter (where place = 'home')::int as home from daily_logs")).rows[0];
  check("every day logged before the switch reads as home", old.n > 0 && old.n === old.home, `${old.home} of ${old.n}`);

  // ── What the server refuses ──
  const bad = await data("setWorkoutPlace", [monday, "garage"]);
  check("a place that is neither home nor gym is refused", bad.status === 400, `${bad.status} ${JSON.stringify(bad.body).slice(0, 120)}`);
  check("and nothing was written by it", (await row(monday)) === undefined && (await lastPlace()) == null);

  // ── The screens, phone width ──
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: TZ, serviceWorkers: "block" });
  ctx.setDefaultTimeout(8000);
  await ctx.addCookies([{ name: "siege_session", value: cookie.split("=")[1], url: BASE }]);
  const page = await ctx.newPage();
  const refused = [];
  const thrown = [];
  page.on("response", async (s) => {
    if (s.url().endsWith("/api/data") && s.status() >= 400) refused.push(`${(s.request().postData() ?? "").slice(0, 80)} ${s.status()}`);
  });
  page.on("pageerror", (e) => thrown.push(e.message.slice(0, 160)));
  const tap = async (loc) => {
    await loc.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await loc.click();
  };
  const lifts = () => page.locator('button[aria-label$=" guide and progress"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label").replace(/ guide and progress$/, "")));
  const pressed = async () => (await page.getByRole("group", { name: "Where you are training" }).locator('button[aria-pressed="true"]').innerText()).trim();
  const openMonday = async () => {
    await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
    await tap(page.getByRole("button", { name: /^monday/i }));
    await page.getByRole("group", { name: "Where you are training" }).waitFor();
    await wait(600);
  };
  const choose = async (label) => {
    await tap(page.getByRole("group", { name: "Where you are training" }).getByRole("button", { name: label, exact: true }));
    await wait(1500);
  };

  await openMonday();
  const home = await lifts();
  check("an unchosen day opens on the home plan", (await pressed()) === "Home" && home.includes("Goblet Squat") && !home.includes("Back Squat"), `${await pressed()}: ${home.join(", ")}`);
  check("the day has no place of its own yet", (await row(monday)).place == null);

  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await wait(1500);
  let r = await row(monday);
  check("a set ticked at home is saved under its home lift, and the day becomes a home day", r.place === "home" && r.exercise_logs?.["Goblet Squat"]?.[0]?.done === true, `${r.place} ${Object.keys(r.exercise_logs ?? {})}`);

  await choose("Gym");
  const gym = await lifts();
  check("Gym shows the gym plan: the same number of lifts, other lifts in the slots", (await pressed()) === "Gym" && gym.length === home.length && gym[0] === "Back Squat" && !gym.includes("Goblet Squat"), gym.join(", "));
  check("a lift that is the same in both plans keeps its name", gym.includes("Dead Bug") && home.includes("Dead Bug"));
  r = await row(monday);
  check("the choice is saved on the day and as the place last chosen", r.place === "gym" && (await lastPlace()) === "gym", `${r.place} / ${await lastPlace()}`);
  check("switching touched no set", r.exercise_logs?.["Goblet Squat"]?.[0]?.done === true);

  await tap(page.getByRole("button", { name: "increase kg" }).first());
  await wait(900);
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await wait(1500);
  r = await row(monday);
  check("a set ticked at the gym is saved under its gym lift, beside the home one", r.exercise_logs?.["Back Squat"]?.[0]?.done === true && r.exercise_logs?.["Goblet Squat"]?.[0]?.done === true, JSON.stringify(r.exercise_logs?.["Back Squat"]?.[0] ?? null));
  check("a gym lift never logged opens at its own starting load, not the dumbbells' 15 kg", r.exercise_logs?.["Back Squat"]?.[0]?.load === 41, r.exercise_logs?.["Back Squat"]?.[0]?.load);

  await openMonday();
  check("after a reload the day is still on Gym, its gym set still ticked", (await pressed()) === "Gym" && (await lifts())[0] === "Back Squat" && (await page.getByRole("button", { name: "Mark set not done" }).count()) === 1);

  await tap(page.getByRole("button", { name: "Back Squat guide and progress" }));
  const sheet = await page.getByRole("heading", { name: "Back Squat" }).locator("xpath=ancestor::div[contains(@class,'max-w-2xl')][1]").innerText();
  check("a gym lift's sheet says what to log, with no home note", /At the gym:/.test(sheet) && /bar included/.test(sheet) && !/Home \(15kg\)/.test(sheet), sheet.replace(/\s+/g, " ").slice(0, 200));
  check("and its form cue and muscles are there", /Form key:/.test(sheet) && /quads/i.test(sheet));
  await page.screenshot({ path: `${SHOTS}/siege-gym-sheet-390.png` });
  await tap(page.getByRole("button", { name: "Close" }));

  await page.screenshot({ path: `${SHOTS}/siege-gym-390.png`, fullPage: true });
  const fit = async () => page.evaluate(() => ({ over: document.documentElement.scrollWidth - window.innerWidth, tall: [...document.querySelectorAll('[aria-label="Where you are training"] button')].map((b) => Math.round(b.getBoundingClientRect().height)) }));
  let f = await fit();
  check("390px: nothing overflows, each side of the switch is at least 44px tall", f.over <= 0 && f.tall.length === 2 && f.tall.every((h) => h >= 44), JSON.stringify(f));
  await page.setViewportSize({ width: 320, height: 640 });
  await wait(400);
  f = await fit();
  await page.screenshot({ path: `${SHOTS}/siege-gym-320.png`, fullPage: true });
  check("320px: the same", f.over <= 0 && f.tall.every((h) => h >= 44), JSON.stringify(f));
  await page.setViewportSize({ width: 390, height: 844 });

  // ── Another day, not yet chosen, opens in the place last chosen; a trained day stays where it was ──
  await tap(page.getByRole("button", { name: /^tuesday/i }));
  await wait(1200);
  const tue = await lifts();
  check("the next unchosen day opens on Gym", (await pressed()) === "Gym" && tue[0] === "Lat Pulldown", tue.join(", "));
  check("without being given a place until a set is saved", (await row(tuesday))?.place == null);

  // ── What fixes a day's place: the plan the set was saved from, never a guess ──
  const set = { set: 1, load: 15, reps: 10, done: true, ts: new Date().toISOString() };
  const made = await data("getOrCreateDailyLog", [oldMonday]);
  check("a day opened by this app starts unchosen", made.status === 200 && (await row(oldMonday)).place == null);
  // An app cached from before the switch shows only the home plan and names no place. The place last chosen is Gym here.
  const stale = await data("upsertSet", [oldMonday, "Goblet Squat", 0, set, 4]);
  check("a set saved by an app from before the switch makes its day a home day, though Gym was chosen last", stale.status === 200 && (await lastPlace()) === "gym" && (await row(oldMonday)).place === "home", `${stale.status} ${(await row(oldMonday))?.place}`);
  const oldTuesday = shift(oldMonday, 1);
  await data("getOrCreateDailyLog", [oldTuesday]);
  const named = await data("upsertSet", [oldTuesday, "Lat Pulldown", 0, set, 4, "gym"]);
  check("a set saved from the gym plan makes its day a gym day", named.status === 200 && (await row(oldTuesday)).place === "gym", `${named.status} ${(await row(oldTuesday))?.place}`);
  const wrong = await data("upsertSet", [oldTuesday, "Lat Pulldown", 1, set, 4, "garage"]);
  check("a set naming a place that is neither is refused, and not saved", wrong.status === 400 && (await row(oldTuesday)).exercise_logs["Lat Pulldown"].length === 1, wrong.status);
  // The deployment from before the switch inserts a day without naming a place (the rollback target).
  const oldWednesday = shift(oldMonday, 2);
  await db.query("insert into daily_logs (id, date, steps, steps_goal, meals, calories_goal, fruit_eaten, completed_exercises, exercise_weights, morning_walk_completed, evening_walk_completed, water_bottles, water_goal) values (gen_random_uuid()::text, $1, 0, 15000, '[]', 2400, false, '[]', '{}', false, false, 0, 7)", [oldWednesday]);
  check("a day made by the deployment from before the switch is a home day", (await row(oldWednesday)).place === "home");

  await tap(page.getByRole("button", { name: /^monday/i }));
  await wait(1000);
  await choose("Home");
  r = await row(monday);
  check("back on Home: the home lifts, with the home set still ticked and the gym set kept", (await lifts())[0] === "Goblet Squat" && (await page.getByRole("button", { name: "Mark set not done" }).count()) === 1 && r.exercise_logs?.["Back Squat"]?.[0]?.done === true && r.place === "home");
  check("the days trained earlier did not move with the switch", (await row(oldMonday)).place === "home" && (await row(oldTuesday)).place === "gym" && (await lastPlace()) === "home");
  check("no data request was refused, no page error", refused.length === 0 && thrown.length === 0, [...refused, ...thrown].join(" | "));

  // ── The review reads the plan of the place ──
  const reviewOf = async () => {
    const n = stub.reviews.length;
    const res = await post("/api/coach/review", { date: monday });
    const j = await res.json().catch(() => null);
    return { status: res.status, j, sent: stub.reviews[n] ?? "" };
  };
  let rv = await reviewOf();
  check("home day: the review is given the home plan, the gym lift as outside it, and no word of the gym", rv.status === 200 && /Goblet Squat: planned/.test(rv.sent) && /Back Squat: not in that day's programme/.test(rv.sent) && !/trained at the gym/.test(rv.sent), `${rv.status} ${JSON.stringify(rv.j).slice(0, 160)}`);
  check("and its instructions no longer call the programme dumbbell-only", /at a gym with a barbell, cables and machines/.test(rv.sent) && !/Upper\/Lower dumbbell programme/.test(rv.sent));
  await data("setWorkoutPlace", [monday, "gym"]);
  rv = await reviewOf();
  check("gym day: the same sets are reviewed again, against the gym plan, told it was the gym", rv.status === 200 && /Back Squat: planned/.test(rv.sent) && /Goblet Squat: not in that day's programme/.test(rv.sent) && /trained at the gym on the gym plan/.test(rv.sent), `${rv.status} ${JSON.stringify(rv.j).slice(0, 160)}`);

  // ── The coach's record says where today is ──
  const ask = async () => {
    const n = stub.turns.length;
    const res = await post("/api/coach", { text: "What is today's session?" });
    await res.text();
    return { status: res.status, sent: stub.turns[n] ?? "" };
  };
  const restDay = [0, 3].includes(dowOf(today)); // Sunday, Wednesday: no lifts, so no word of equipment
  await data("setWorkoutPlace", [today, "gym"]);
  let turn = await ask();
  check("the coach is told today is at the gym", turn.status === 200 && (restDay || /Where: at the gym today/.test(turn.sent)), `${turn.status} ${turn.sent.length} chars${restDay ? ", a rest day" : ""}`);
  await data("setWorkoutPlace", [today, "home"]);
  turn = await ask();
  check("and at home once today is switched back", turn.status === 200 && (restDay || (/Where: at home today/.test(turn.sent) && !/Where: at the gym today/.test(turn.sent))), `${turn.status}`);

  // ── The voice script takes only the plan of today's place ──
  if (!restDay) {
    await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
    await page.getByRole("group", { name: "Where you are training" }).waitFor();
    await wait(600);
    const homeToday = await lifts();
    await choose("Gym");
    const gymToday = await lifts();
    const plan = (names) => ({ plan: names.map((name) => ({ name, reps: "8-12", bodyweight: false, last: null, levelUp: false, sets: [{ load: 20, reps: 8 }] })) });
    const a = await post("/api/voice/script", plan(homeToday));
    const b = await post("/api/voice/script", plan(gymToday));
    const lines = (await b.json().catch(() => null))?.lines ?? null;
    check("with today on Gym, the home plan is not today's workout and the gym plan is", a.status === 400 && b.status === 200 && gymToday.join() !== homeToday.join(), `${a.status} / ${b.status}: ${gymToday.join(", ")}`);
    check("and Claude was asked for lines for the gym lifts only, which came back", stub.scripts.length === 1 && stub.scripts[0].join() === gymToday.join() && lines != null, `${stub.scripts.length} asked: ${stub.scripts[0]?.join(", ")} | ${JSON.stringify(lines).slice(0, 120)}`);
  }
  await ctx.close();
} catch (e) {
  failed = e;
  check("the run finished", false, e.message.split("\n").slice(0, 3).join(" | "));
}
await browser.close();
await db.end();
server.close();
const errors = serverLog.split("\n").filter((l) => /error/i.test(l)).slice(0, 6);
console.log(`server log, errors: ${errors.length ? errors.join(" | ") : "none"}`);
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
stopServer("SIGTERM");
process.exit(results.every(Boolean) && !failed ? 0 : 1);
