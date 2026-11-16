// The coach's assessment, end to end, against a local copy of the database and stand-ins for Claude and
// OpenAI (nothing billed): the effort tap in the rest bar, the tick's own time, the facts the review is
// given, the review said aloud when the last set goes in and shown on the card, one review per set of
// numbers, a number Claude made up never shown, and the phone layout at 390 and 360.
// DATABASE_URL=postgresql://... node scripts/e2e-assess.mjs   (npm run build first; a fresh copy each run)
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit } = req("playwright-core");
const pg = req("pg");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3261;
const STUB = 3260;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS ?? tmpdir();
const TZ = "Africa/Lagos";
const lines = [];
const out = (s) => {
  lines.push(s);
  console.log(s);
};
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  out(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 400)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TONE = Buffer.from(readFileSync(new URL("../scripts/fixtures/tone.mp3.b64", import.meta.url), "utf8").trim(), "base64");

// ── Stand-ins ──
const stub = { reviews: [], reviewAt: [], scripts: [], reviewBad: false, reviewDelay: 0, fail: 0, longSpoken: false };
// As a model writing for the ear may: words for 12 and 10, "17 and a half" for the app's own 17.5 (17 alone
// is in none of these facts), and "bodyweight", the exercise kind, which is not private. All said.
const GOOD_SPOKEN = "Strong session. Every Romanian deadlift set reached twelve, so next time go to 17 and a half kilos and start at ten. Keep the bodyweight core work as it is.";
const server = createServer((rq, res) => {
  let body = "";
  rq.on("data", (d) => (body += d));
  rq.on("end", async () => {
    const j = body ? JSON.parse(body) : {};
    if (rq.url.startsWith("/v1/messages")) {
      const user = String(j.messages?.[0]?.content ?? "");
      let answer;
      if (JSON.stringify(j.output_config?.format ?? {}).includes('"verdict"')) {
        stub.reviews.push(j);
        stub.reviewAt.push(Date.now());
        if (stub.reviewDelay) await wait(stub.reviewDelay);
        if (stub.fail) {
          // The API turning the request away before a model runs (overloaded): billed nothing.
          const status = stub.fail;
          stub.fail = 0;
          res.writeHead(status, { "content-type": "application/json" });
          return res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
        }
        const names = [...user.matchAll(/^(\S[^\n]*?): (?:planned |not in that day's programme)/gm)].map((m) => m[1]);
        const done = user.match(/Done: (\d+) of (\d+) planned sets/);
        answer = stub.reviewBad
          ? {
              verdict: `${done?.[1]} of ${done?.[2]} planned sets done, so go to 18 and a half kilos next time.`,
              lifts: names.map((n) => ({ name: n, call: n === "DB Walking Lunge" ? "Add thirty seven reps next time." : n === "Dead Bug" ? "Hold 15 kg on it next time." : "Steady work." })),
              nextTime: ["Do 23 sets.", "Rest the full 90 seconds between sets.", "Add 10% more reps."],
              spoken: "Great session, twenty three more sets next time.",
            }
          : {
              verdict: `A strong session — ${done?.[1]} of ${done?.[2]} planned sets done, with 6 more reps on the goblet squat than last time.`,
              lifts: names.map((n) => ({ name: n, call: n === "DB Romanian Deadlift" ? "Every set reached 12, so the load goes up next time." : "Solid work at a steady effort." })),
              nextTime: ["Add 2.5 kg to the Romanian deadlift and start at 10 reps.", "Hold 15 kg on the goblet squat and chase 12 on every set."],
              // Long words: past 320 characters (the old cap was 360) while under the 60 word limit.
              spoken: stub.longSpoken ? `${GOOD_SPOKEN} ${"Concentrate thoroughly throughout, maintaining consistently deliberate, controlled repetitions. ".repeat(2)}`.trim() : GOOD_SPOKEN,
            };
      } else {
        stub.scripts.push(j);
        const names = [...user.matchAll(/^- (.+?): /gm)].map((m) => m[1]);
        answer = { exercises: names.map((n) => ({ name: n, line: `${n.replace(/^DB /, "")}. Stand-in line.` })) };
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 600, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
    }
    if (rq.url.startsWith("/v1/audio/speech")) {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      return res.end(TONE);
    }
    res.writeHead(404);
    res.end("{}");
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
const signIn = async (label) => {
  const code = [...randomBytes(8)].map((b) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[b % 32]).join("");
  await db.query("insert into pairing_code (code_hash, expires_at) values ($1, now() + interval '10 minutes')", [createHash("sha256").update(code).digest("base64url")]);
  const r = await fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ code, label }) });
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
};
const cookie = await signIn("Assessment test");
const post = (path, body, extra = {}) => fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-tz": TZ, ...extra }, body: JSON.stringify(body) });
const data = (fn, args) => post("/api/data", { fn, args }, { cookie });
const savedProfile = (await db.query("select coach_enabled from user_profiles where id = 'default-user'")).rows[0];

const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long" }).format(new Date()).toLowerCase();
const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const lastWeek = addDays(today, -7);
const setsOf = async (date) => (await db.query("select exercise_logs from daily_logs where date = $1", [date])).rows[0]?.exercise_logs ?? {};
const seed = async (date, logs) => {
  await data("getOrCreateDailyLog", [date]);
  await db.query("update daily_logs set exercise_logs = $2::jsonb, completed_exercises = '[]'::jsonb where date = $1", [date, JSON.stringify(logs)]);
};
const reviewRows = async () => Number((await db.query("select count(*)::int as n from coach_usage where note = 'session review'")).rows[0].n);

// The fixture: last Monday's Lower A (no effort, no tick times, as old logs are), and today's with all
// but the last set done, effort tapped on all but one, ticks about two minutes apart.
const T0 = Date.parse(`${today}T07:00:00Z`);
const at = (s) => new Date(T0 + s * 1000).toISOString();
const S = (n, load, reps, rpe, t) => ({ set: n, load, reps, done: true, ts: at(t), doneAt: at(t), ...(rpe ? { rpe } : {}) });
const P = (n, load, reps) => ({ set: n, load, reps, done: true, ts: `${lastWeek}T07:00:00.000Z` });
const LAST_WEEK = {
  "Goblet Squat": [P(1, 15, 10), P(2, 15, 10), P(3, 15, 10), P(4, 15, 9)],
  "DB Walking Lunge": [P(1, 15, 10), P(2, 15, 10), P(3, 15, 10)],
  "DB Romanian Deadlift": [P(1, 15, 10), P(2, 15, 10), P(3, 15, 10), P(4, 15, 10)],
  "DB Standing Calf Raise": [P(1, 15, 12), P(2, 15, 12), P(3, 15, 12), P(4, 15, 12)],
  "Dead Bug": [P(1, null, 10), P(2, null, 10), P(3, null, 10)],
};
const TODAY = {
  "Goblet Squat": [S(1, 15, 12, 7, 0), S(2, 15, 12, 8.5, 125), S(3, 15, 11, 8.5, 250), S(4, 15, 10, 10, 380)],
  "DB Walking Lunge": [S(1, 15, 10, 8.5, 600), S(2, 15, 10, 8.5, 730), S(3, 15, 10, undefined, 860)],
  "DB Romanian Deadlift": [S(1, 15, 12, 7, 1100), S(2, 15, 12, 7, 1225), S(3, 15, 12, 8.5, 1350), S(4, 15, 12, 8.5, 1480)],
  "DB Standing Calf Raise": [S(1, 15, 15, 8.5, 1700), S(2, 15, 14, 8.5, 1800), S(3, 15, 13, 10, 1900), S(4, 15, 12, 10, 2000)],
  "Dead Bug": [S(1, null, 10, 7, 2200), S(2, null, 10, 8.5, 2290)],
  // Not in Monday's programme: counted apart, never in "of 18 planned".
  "Push-up AMRAP": [S(1, null, 20, 8.5, 2320), S(2, null, 18, 10, 2340)],
};

let browser;
try {
  if (weekday !== "monday") throw new Error(`this test's fixture is Monday's Lower A; today in Lagos is ${weekday}`);

  // ── The routes ──
  check("reading a review without a session is refused", (await fetch(`${BASE}/api/coach/review?date=${today}`, { headers: { "x-tz": TZ } })).status === 401);
  check("writing a review without a session is refused", (await post("/api/coach/review", { date: today })).status === 401);
  check("a day that is not a date is refused", (await post("/api/coach/review", { date: "2026-02-30" }, { cookie })).status === 400);
  check("a day in the future is refused", (await post("/api/coach/review", { date: addDays(today, 1) }, { cookie })).status === 400);
  check("a day past the review window is refused", (await post("/api/coach/review", { date: addDays(today, -401) }, { cookie })).status === 400);
  await data("getOrCreateDailyLog", [addDays(today, -1)]);
  const empty = await (await post("/api/coach/review", { date: addDays(today, -1) }, { cookie })).json();
  check("the control: a day with no set done is not reviewed, and nothing is asked or paid", empty.nothing === true && empty.review === null && stub.reviews.length === 0 && (await reviewRows()) === 0, JSON.stringify(empty));

  // The control for every read-back below: a field the server does not take is dropped, and the read-back sees it.
  await seed(today, {});
  await seed(lastWeek, LAST_WEEK);
  await data("upsertSet", [today, "Goblet Squat", 0, { set: 1, load: 15, reps: 12, done: false, ts: new Date().toISOString(), zzz: 1 }, 4]);
  check("the control: a field the server does not take is dropped, and the read-back catches it", (await setsOf(today))["Goblet Squat"]?.[0] && !("zzz" in (await setsOf(today))["Goblet Squat"][0]));
  await seed(today, {});

  // ── The browser ──
  browser = await webkit.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: TZ, serviceWorkers: "block" });
  await ctx.addCookies([{ name: "siege_session", value: cookie.split("=")[1], url: BASE }]);
  await ctx.addInitScript(() => {
    window.__spoken = [];
    window.addEventListener("siege:voice", (e) => window.__spoken.push(e.detail.text));
    HTMLMediaElement.prototype.play = function () {
      queueMicrotask(() => this.dispatchEvent(new Event("ended")));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {};
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { speak: (u) => queueMicrotask(() => u.onend?.(new Event("end"))), cancel: () => {}, getVoices: () => [] },
    });
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => Object.assign(new EventTarget(), { release: async () => {} }) } });
    Object.defineProperty(navigator, "audioSession", { configurable: true, value: { type: "auto" } });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  await page.clock.install({ time: new Date(T0 + 2350 * 1000) });
  const pump = async (ms) => {
    for (let t = 0; t < ms; t += 100) {
      await page.clock.runFor(100);
      await wait(25);
    }
  };
  const until = async (fn, ms = 20_000) => {
    for (let t = 0; t < ms; t += 100) {
      if (await fn()) return true;
      await page.clock.runFor(100);
      await wait(40);
    }
    return false;
  };
  const spoken = () => page.evaluate(() => window.__spoken.slice());
  const tap = async (loc) => {
    await loc.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await loc.click();
  };
  // A tap before React has hydrated the card does nothing: wait until the set buttons carry their handlers.
  const hydrated = () =>
    page.waitForFunction(() => {
      const b = document.querySelector("button[aria-label='Mark set done'], button[aria-label='Mark set not done']");
      return Boolean(b && Object.keys(b).some((k) => k.startsWith("__reactProps")));
    });
  const settle = async () => {
    await pump(800);
    await page.waitForLoadState("networkidle").catch(() => {});
  };
  const layout = async (sel) =>
    page.evaluate((sel) => {
      const root = document.querySelector(sel);
      const btns = root ? [...root.querySelectorAll("button")].map((b) => b.getBoundingClientRect()) : [];
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        found: Boolean(root),
        minH: btns.length ? Math.min(...btns.map((r) => r.height)) : 0,
        outside: btns.filter((r) => r.left < 0 || r.right > window.innerWidth + 0.5).length,
        count: btns.length,
      };
    }, sel);

  // Effort, without the voice coach: the set ticks, the rest bar asks, one tap saves it on the set.
  await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
  await hydrated();
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await settle();
  const rest = page.getByRole("region", { name: "Rest" });
  const chips = rest.getByRole("group", { name: /How hard was set 1 of Goblet Squat/ });
  const chipText = (await chips.getByRole("button").allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, " ").trim()).join(" | ");
  check("a ticked set: the rest bar asks how hard it was, Easy, Hard or All out", (await chips.count()) === 1 && chipText === "Easy 3+ left | Hard 1 to 2 left | All out none left", chipText);
  let l = await layout("[aria-label='Rest']");
  check("at 390: the rest bar fits, every control in it at least 44 px tall", l.found && l.overflow <= 0 && l.minH >= 44 && l.outside === 0 && l.count === 5, JSON.stringify(l));
  await page.screenshot({ path: `${SHOTS}/assess-rest-390.png` });
  await page.setViewportSize({ width: 360, height: 780 });
  await pump(200);
  l = await layout("[aria-label='Rest']");
  check("at 360: the same", l.found && l.overflow <= 0 && l.minH >= 44 && l.outside === 0, JSON.stringify(l));
  await page.screenshot({ path: `${SHOTS}/assess-rest-360.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  const tickTime = (await setsOf(today))["Goblet Squat"]?.[0]?.doneAt;
  await tap(chips.getByRole("button", { name: /^Hard/ }));
  await settle();
  let set1 = (await setsOf(today))["Goblet Squat"]?.[0];
  check("Hard is saved on the set itself (RPE 8.5), with the tick's own time", set1?.rpe === 8.5 && set1.done === true && typeof set1.doneAt === "string" && set1.doneAt === tickTime, JSON.stringify(set1));
  check("and the question leaves once answered", (await rest.getByRole("group").count()) === 0);
  await tap(page.getByRole("button", { name: "increase reps" }).first());
  await settle();
  const set1b = (await setsOf(today))["Goblet Squat"]?.[0];
  check("an edit after the tick moves its edit time, never its tick time, and keeps the effort", set1b?.reps === (set1?.reps ?? 0) + 1 && set1b.doneAt === set1.doneAt && set1b.ts !== set1.ts && set1b.rpe === 8.5, `${JSON.stringify(set1)} -> ${JSON.stringify(set1b)}`);
  check("no review is asked for a day not finished", stub.reviews.length === 0);

  // ── The last set of the day, with the voice coach ──
  await seed(today, TODAY);
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("siege-voice-lines")).forEach((k) => localStorage.removeItem(k)));
  await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
  await hydrated();
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  check("the coach starts on the one set left", await until(async () => (await spoken()).some((t) => /^Last set\. 10 reps each side\. When you're ready\.$/.test(t))), (await spoken()).join(" | "));
  const script = stub.scripts.at(-1);
  const recordText = (script?.system ?? []).map((b) => b.text).join("\n");
  check("the coach's record now carries the last workout set by set, with the effort tapped", /## His last workout, set by set/.test(recordText) && /set 4: 15 kg x 10, all out/.test(recordText), recordText.match(/## His last workout[^\n]*\n[^\n]*\n[^\n]*/)?.[0]);
  check("and no longer says his dumbbells stop at 15 kg", /heavier than 15 kg/.test(recordText) && !/fixed 15 kg/.test(recordText));
  stub.reviewDelay = 1500;
  const before = (await spoken()).length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  const bar = page.getByRole("region", { name: "Voice coach" });
  check("the last set: the wrap-up first", await until(async () => (await spoken()).slice(before).some((t) => /^That's .+ done\. 18 sets\./.test(t)), 8000), (await spoken()).slice(before).join(" | "));
  const lastChips = bar.getByRole("group", { name: /How hard was set 3 of Dead Bug/ });
  check("then the bar says it is reviewing, and asks how hard the last set was", (await until(async () => /Reviewing the session\./.test((await bar.textContent()) ?? ""), 6000)) && (await lastChips.count()) === 1, (await bar.textContent())?.slice(0, 160));
  check("and nothing is sent to the coach before that answer", stub.reviews.length === 0);
  const waiting = page.getByRole("region", { name: "Coach's review" });
  check("meanwhile the card says so, and offers no second review", /Reviewing the session\./.test((await waiting.textContent()) ?? "") && (await waiting.getByRole("button").count()) === 0, (await waiting.textContent())?.slice(0, 120));
  l = await layout("[aria-label='Voice coach']");
  check("at 390: the coach bar with the question fits, every control at least 44 px", l.found && l.overflow <= 0 && l.minH >= 44 && l.outside === 0, JSON.stringify(l));
  await page.screenshot({ path: `${SHOTS}/assess-coachbar-390.png` });
  await tap(lastChips.getByRole("button", { name: /^All out/ }));
  check("the review is spoken when it comes", await until(async () => (await spoken()).includes(GOOD_SPOKEN), 25_000), (await spoken()).slice(before).join(" | "));
  const asked = stub.reviews[0];
  const facts = String(asked?.messages?.[0]?.content ?? "");
  check("one review was asked, of Opus 5.5 at low effort, as structured output", stub.reviews.length === 1 && asked.model === "claude-opus-5-5" && asked.output_config?.effort === "low" && asked.output_config?.format?.type === "json_schema", `${stub.reviews.length} ${asked?.model} ${JSON.stringify(asked?.output_config ?? {}).slice(0, 80)}`);
  check("it waited for the last set's save and its effort: Dead Bug set 3 reads all out", /set 3: 10 reps, all out/.test(facts), facts.match(/^Dead Bug[\s\S]*?Effort:[^\n]*/m)?.[0]);
  check("the day in numbers: 18 of 18 planned sets, 5 of 5 lifts, and work outside the programme counted apart", /Done: 18 of 18 planned sets; 5 of 5 lifts complete, 5 started\. Also 2 sets of lifts outside that day's programme\./.test(facts) && /Effort tapped on 19 of 20 done sets\./.test(facts) && /^Push-up AMRAP: not in that day's programme; logged anyway\./m.test(facts), facts.split("\n").slice(0, 4).join(" / "));
  check("a lift against last week: 45 reps and 675 kg, 6 more reps and 90 kg more, set by set", /45 reps in all, 675 kg moved/.test(facts) && /Against it: 6 more reps, 90 kg more moved, the same load\. Set by set: set 1, 2 more; set 2, 2 more; set 3, 1 more; set 4, 1 more\./.test(facts), facts.match(/^Goblet Squat[\s\S]*?next step[^\n]*/m)?.[0]);
  check("reps falling across the sets, and a new best, are worked out by the app", /Reps fell by 2 from the first done set to the last\./.test(facts) && /Goblet Squat[\s\S]*?A new best estimated one-rep max\.[\s\S]*?DB Walking Lunge/.test(facts));
  const minutes = Number(facts.match(/^Time: (\d+) minutes from the first tick to the last/m)?.[1]);
  check("the time between ticks is read from the ticks: 125 seconds, a session of about 40 minutes", /set 2: 15 kg x 12, hard, 125 seconds after the tick before/.test(facts) && minutes >= 39 && minutes <= 45, facts.match(/^Time:[^\n]*/m)?.[0]);
  check("every set at the top of the range: the app's next step is to add load", /Every prescribed set reached 12, the top of the range\.[\s\S]*?Add 2\.5kg/.test(facts.match(/^DB Romanian Deadlift[\s\S]*?(?=^DB Standing)/m)?.[0] ?? ""));
  check("the control: a set with no effort tapped says so, and is not guessed", /DB Walking Lunge[^\n]*\n[^\n]*set 3: 15 kg x 10, effort not tapped/.test(facts));
  // "bodyweight" names an exercise with no load (Dead Bug); his own weight is the weigh-ins and the profile's 151 kg.
  const weightTalk = /weigh-?in|body weight|trend weight|\bweighs?\b|\bweight loss\b/i;
  check("food goes in as fuel; his body weight does not go in at all", /He eats to a deficit target of/.test(facts) && /The day before:/.test(facts) && !weightTalk.test(facts) && !/\b151\b/.test(facts), `${facts.split("CONTEXT")[1]} | ${facts.match(weightTalk)?.[0]} | 151: ${facts.match(/.{30}\b151\b.{10}/)?.[0]}`);
  check("the control: the same check catches a weigh-in line", weightTalk.test("Latest weigh-in 151 kg") && /\b151\b/.test("151 kg"));
  await pump(3000);
  const card = page.getByTestId("session-review");
  await card.waitFor({ timeout: 5000 }).catch(() => {});
  const cardText = (await card.textContent().catch(() => "")) ?? "";
  check("the card shows the review: the verdict, each lift, and next time", /A strong session, 18 of 18 planned sets done/.test(cardText) && /Romanian Deadlift\. Every set reached 12/.test(cardText) && /Add 2\.5 kg to the Romanian deadlift/.test(cardText), cardText.slice(0, 200));
  check("with its dash turned into a comma", !/[–—]/.test(cardText));
  check("the session closes once the review is said", await until(async () => (await bar.count()) === 0, 12_000));
  check("one paid review recorded against the coach's budget", (await reviewRows()) === 1);
  l = await layout("[aria-label=\"Coach's review\"]");
  check("at 390: the review fits", l.found && l.overflow <= 0, JSON.stringify(l));
  await page.getByRole("region", { name: "Coach's review" }).screenshot({ path: `${SHOTS}/assess-review-390.png` });

  stub.reviewDelay = 0;
  // ── The same sets again: never paid twice ──
  const notDone = page.getByRole("button", { name: "Mark set not done" });
  await tap(notDone.last());
  await settle();
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await pump(16_500);
  await settle();
  check("un-ticking the last set and ticking it again: the stored review, no new call, no new charge", stub.reviews.length === 1 && (await reviewRows()) === 1, `${stub.reviews.length} calls, ${await reviewRows()} charges`);

  // ── A set changed after the review ──
  const reviewBlock = page.getByRole("region", { name: "Coach's review" });
  const changeASet = async () => {
    await tap(page.getByRole("button", { name: "increase reps" }).first());
    await settle();
    await until(async () => (await reviewBlock.getByRole("button", { name: "Review again" }).count()) === 1, 8000);
  };
  await changeASet();
  check("a set changed since: the review says so, and offers another", /Your sets have changed since this review\./.test((await reviewBlock.textContent()) ?? ""));
  const tappedAt = Date.now();
  await tap(reviewBlock.getByRole("button", { name: "Review again" }));
  const again = await until(async () => stub.reviews.length === 2 && !/Reviewing the session|changed since/.test((await reviewBlock.textContent()) ?? ""), 10_000);
  check("asked again, it is written again from the new sets", again && (await reviewRows()) === 2, `${stub.reviews.length} calls, ${await reviewRows()} charges, asked ${stub.reviewAt[1] ? stub.reviewAt[1] - tappedAt : "never"} ms after the tap, ${(await reviewBlock.textContent())?.slice(0, 120)} || ${(await reviewBlock.textContent())?.slice(-160)}`);

  // The control for the number check: a review quoting numbers the app never gave.
  stub.reviewBad = true;
  await changeASet();
  await tap(reviewBlock.getByRole("button", { name: "Review again" }));
  await until(async () => stub.reviews.length === 3, 10_000);
  await settle();
  const stored = (await db.query("select review from session_review where day = $1", [today])).rows[0]?.review;
  const badText = (await reviewBlock.textContent()) ?? "";
  check("a sentence with a number the app never gave is not shown, and the review says which and why", !/thirty seven|\b23 sets/.test(badText) && stored?.dropped?.includes("DB Walking Lunge: number 37") && stored.dropped.includes("next 1: number 23"), JSON.stringify(stored?.dropped));
  check("a lift's sentence borrowing another lift's number is not shown (15 kg is the squat's, not the dead bug's)", !/Hold 15 kg on it/.test(badText) && stored?.dropped?.includes("Dead Bug: number 15"), JSON.stringify(stored?.dropped));
  check("a percentage, a number the app never worked out, is not shown", !/10%/.test(badText) && stored?.dropped?.includes("next 3: percentage"), JSON.stringify(stored?.dropped));
  check("a number written in words is checked like digits: twenty three, never given, is not spoken", stored?.spoken === null && stored.dropped.includes("spoken: number 23"), JSON.stringify(stored?.dropped));
  check("the rest of that review stands", /Rest the full 90 seconds between sets\./.test(badText) && /Steady work\./.test(badText), badText.slice(0, 160));
  check("18 and a half is read as 18.5, not 18, so a load the app never gave is not shown, and the app's own count stands in", stored?.dropped?.includes("verdict: number 18.5") && /^18 of 18 planned sets done\.$/.test(stored.verdict), `${stored?.verdict} | ${JSON.stringify(stored?.dropped)}`);
  stub.reviewBad = false;

  // At most four a day.
  await db.query("update session_review set generations = 4 where day = $1", [today]);
  await changeASet();
  await tap(reviewBlock.getByRole("button", { name: "Review again" }));
  await settle();
  check("a fifth review of the same day is refused, unpaid, and says why", (await until(async () => /reviewed 4 times/.test((await reviewBlock.textContent()) ?? ""), 6000)) && stub.reviews.length === 3, (await reviewBlock.textContent())?.slice(-140));

  // The coach switched off.
  await db.query("update session_review set generations = 0 where day = $1", [today]);
  await db.query("update user_profiles set coach_enabled = false where id = 'default-user'");
  await tap(reviewBlock.getByRole("button", { name: "Review again" }));
  await settle();
  check("coach off: no review, nothing asked, and the card says why", (await until(async () => /The coach is off\. Turn it on in Settings\./.test((await reviewBlock.textContent()) ?? ""), 6000)) && stub.reviews.length === 3);
  await db.query("update user_profiles set coach_enabled = $1 where id = 'default-user'", [savedProfile.coach_enabled]);

  // ── Straight to the route ──
  const bumpASet = (n) => db.query(`update daily_logs set exercise_logs = jsonb_set(exercise_logs, '{DB Standing Calf Raise,0,reps}', to_jsonb($2::int)) where date = $1`, [today, n]);
  await db.query("update session_review set generations = 0 where day = $1", [today]);
  await bumpASet(16);
  stub.reviewDelay = 1500;
  stub.longSpoken = true;
  const calls = stub.reviews.length;
  const both = await Promise.all([post("/api/coach/review", { date: today }, { cookie }), wait(150).then(() => post("/api/coach/review", { date: today }, { cookie }))].map((p) => p.then((r) => r.json())));
  stub.reviewDelay = 0;
  stub.longSpoken = false;
  const longOne = (await db.query("select review from session_review where day = $1", [today])).rows[0]?.review;
  check("a spoken close longer than the voice will say (320 characters) is not spoken", longOne?.spoken === null && longOne.dropped.includes("spoken: length"), JSON.stringify(longOne?.dropped));
  check("two requests at once: one review written, the other told one is under way, one call paid", stub.reviews.length === calls + 1 && both.filter((v) => v.pending).length === 1 && both.filter((v) => v.review && !v.stale && !v.pending).length === 1, `${stub.reviews.length - calls} calls | ${JSON.stringify(both.map((v) => ({ pending: v.pending, stale: v.stale, has: Boolean(v.review) })))}`);
  const gen0 = (await db.query("select generations from session_review where day = $1", [today])).rows[0].generations;
  await bumpASet(17);
  stub.fail = 529;
  const refusedView = await (await post("/api/coach/review", { date: today }, { cookie })).json();
  const gen1 = (await db.query("select generations, pending_token from session_review where day = $1", [today])).rows[0];
  const refusedRow = (await db.query("select cost_micros, ok from coach_usage where note is null and ok = false order by created_at desc limit 1")).rows[0];
  check("the API turning a review away: the card says so, nothing is charged, and it costs none of the day's four tries", /could not review/.test(refusedView.reason ?? "") && gen1.generations === gen0 && gen1.pending_token === null && Number(refusedRow?.cost_micros) === 0 && refusedRow?.ok === false, `${refusedView.reason} | generations ${gen0} -> ${gen1.generations} | ${JSON.stringify(refusedRow)}`);
  // The eve of a deload week: the next step follows the lift's next session (week 9, no load added).
  const savedStart = (await db.query("select sprint_start_date from user_profiles where id = 'default-user'")).rows[0].sprint_start_date;
  await db.query("update user_profiles set sprint_start_date = $1 where id = 'default-user'", [addDays(today, -49)]);
  await post("/api/coach/review", { date: today }, { cookie });
  const eve = String(stub.reviews.at(-1)?.messages?.[0]?.content ?? "");
  const rdl = eve.match(/^DB Romanian Deadlift[\s\S]*?(?=^DB Standing)/m)?.[0] ?? "";
  check("on the eve of a deload week the next step adds no load, as the card will say then", /Training phase: Build · Week 8\./.test(eve) && /next step for it: "Stay at 15kg/.test(rdl) && !/Add 2\.5kg/.test(rdl), rdl.match(/next step[^\n]*/)?.[0]);
  await db.query("update user_profiles set sprint_start_date = $1 where id = 'default-user'", [savedStart]);

  // ── The last tick does not save: no review, and its effort never ticks it ──
  await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
  await hydrated();
  await tap(page.getByRole("button", { name: "Mark set not done" }).last());
  await settle();
  let failTick = true;
  await page.route("**/api/data", async (route) => {
    const b = route.request().postDataJSON();
    if (failTick && b?.fn === "upsertSet") {
      failTick = false;
      await wait(800); // long enough to tap the effort for it while its save is still out
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "A stand-in failure." }) });
    }
    return route.continue();
  });
  const before3 = stub.reviews.length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  const failChips = page.getByRole("region", { name: "Rest" }).getByRole("group");
  const tappedEffort = (await failChips.count()) === 1;
  if (tappedEffort) await failChips.getByRole("button", { name: /^Hard/ }).click();
  await pump(16_500);
  await settle();
  const deadBug3 = (await setsOf(today))["Dead Bug"]?.[2];
  check("a last tick that failed to save: no review is asked or paid, and the card does not say it is reviewing", stub.reviews.length === before3 && !/Reviewing the session/.test((await reviewBlock.textContent()) ?? ""), `${stub.reviews.length - before3} calls | ${(await reviewBlock.textContent())?.slice(0, 100)}`);
  check("and the effort tapped for it while its save was out never ticks it on its own", tappedEffort && !deadBug3?.done, `${tappedEffort} ${JSON.stringify(deadBug3)}`);
  await page.unroute("**/api/data");

  await page.setViewportSize({ width: 360, height: 780 });
  await pump(300);
  l = await layout("[aria-label=\"Coach's review\"]");
  check("at 360: the review card fits, its button at least 44 px", l.found && l.overflow <= 0 && l.minH >= 44 && l.outside === 0, JSON.stringify(l));
  await reviewBlock.screenshot({ path: `${SHOTS}/assess-review-360.png` });

  check("no script error on the page", errors.length === 0, errors.join(" | "));
  check("no dash in anything said", !/[–—]/.test((await spoken()).join(" ")));
} catch (e) {
  check("the run finished", false, e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e);
  const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
  if (pages[0]) {
    await pages[0].screenshot({ path: `${SHOTS}/assess-failed.png` }).catch(() => {});
    out(`page at failure: ${pages[0].url()} | buttons: ${(await pages[0].getByRole("button").allTextContents().catch(() => [])).map((t) => t.trim()).filter(Boolean).slice(0, 14).join(" / ")}`);
  }
} finally {
  await browser?.close().catch(() => {});
  await db.query("update user_profiles set coach_enabled = $1 where id = 'default-user'", [savedProfile.coach_enabled]).catch(() => {});
  await db.end().catch(() => {});
  stopServer("SIGTERM");
  await wait(1500);
  stopServer("SIGKILL");
  server.close();
  // The review the stand-in turned away with a 529 is logged on purpose.
  const errs = serverLog.split("\n").filter((l) => /error|unhandled/i.test(l) && !/review: parts dropped|review failed 529/.test(l));
  out(`server log, unexpected errors: ${errs.length ? errs.slice(0, 5).join(" | ") : "none"}`);
  out(`${results.filter(Boolean).length}/${results.length} passed`);
  writeFileSync(`${tmpdir()}/siege-e2e-assess.log`, lines.join("\n"));
}
