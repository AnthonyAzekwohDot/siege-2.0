// The voice coach, end to end, against a local copy of the database and stand-ins for both APIs (Claude
// writes the session's lines, OpenAI speaks them): nothing is billed. Safari's engine at phone width, with
// the page's clock under the test's control so a 90 second rest takes no time. Audio and the phone's voice
// are stood in for in the page (desktop WebKit proves nothing about an iPhone's speaker): the test checks
// what is said, when, and with which numbers. DATABASE_URL=postgresql://... node scripts/e2e-voice.mjs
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
const PORT = 3251;
const STUB = 3250;
const BASE = `http://localhost:${PORT}`;
const lines = [];
const out = (s) => {
  lines.push(s);
  console.log(s);
};
const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  out(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  (${String(detail).slice(0, 300)})` : ""}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A short real MP3 (0.4 s tone), as the speech stand-in's answer.
const TONE = Buffer.from(
  readFileSync(new URL("../scripts/fixtures/tone.mp3.b64", import.meta.url), "utf8").trim(),
  "base64",
);

// ── Stand-ins: Claude (one structured answer) and OpenAI speech ──
const stub = { speech: "ok", speechDelay: 0, badFor: null, claude: [], said: [], reviews: [] };
const server = createServer((rq, res) => {
  let body = "";
  rq.on("data", (d) => (body += d));
  rq.on("end", async () => {
    const j = body ? JSON.parse(body) : {};
    if (rq.url.startsWith("/v1/messages")) {
      // The session's review (scripts/e2e-assess.mjs tests it in full): a short one, so the session can close on it.
      if (JSON.stringify(j.output_config?.format ?? {}).includes('"verdict"')) {
        stub.reviews.push(j);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ verdict: "Done.", lifts: [], nextTime: [], spoken: "Stand-in review." }) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
      }
      stub.claude.push(j);
      const names = [...String(j.messages?.[0]?.content ?? "").matchAll(/^- (.+?): /gm)].map((m) => m[1]);
      const text = JSON.stringify({ exercises: names.map((n) => ({ name: n, line: n === stub.badFor ? `${n}. Hit 100 kilos for 30 reps today.` : `${n.replace(/^DB /, "")}. Stand-in line \u2014 hold the tempo.` })) });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
    }
    if (rq.url.startsWith("/v1/audio/speech")) {
      stub.said.push(j);
      if (stub.speechDelay) await wait(stub.speechDelay);
      if (stub.speech === "nocredits") {
        res.writeHead(429, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "You have no credits remaining. Add credits to continue using the API.", type: "insufficient_quota", code: "insufficient_quota" } }));
      }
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
const cookie = await signIn("Voice test");
const post = (path, body, extra = {}) => fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, ...extra }, body: JSON.stringify(body) });
const savedProfile = (await db.query("select coach_enabled from user_profiles where id = 'default-user'")).rows[0];
let browser;
let foodLog = "";

try {
  // ── The routes ──
  check("speech without a session is refused", (await post("/api/voice/say", { text: "Go." })).status === 401);
  check("a session report without a session is refused", (await post("/api/voice/report", {})).status === 401);
  check("an empty line is refused", (await post("/api/voice/say", { text: " " }, { cookie })).status === 400);
  check("a voice not on the list is refused", (await post("/api/voice/say", { text: "Go.", voice: "robot" }, { cookie })).status === 400);
  const said = await post("/api/voice/say", { text: "Set 1 of 4. 15 kilos, 12 reps. Go.", voice: "coral" }, { cookie });
  const clip = Buffer.from(await said.arrayBuffer());
  const sent = stub.said.at(-1);
  check("a line comes back as MP3, spoken by gpt-4o-mini-tts in the chosen voice with the coach's delivery", said.status === 200 && said.headers.get("content-type") === "audio/mpeg" && clip.length === TONE.length && sent.model === "gpt-4o-mini-tts" && sent.voice === "coral" && /personal trainer/.test(sent.instructions ?? ""), `${said.status} ${clip.length} ${sent?.model} ${sent?.voice}`);
  stub.speech = "nocredits";
  const broke = await post("/api/voice/say", { text: "Go." }, { cookie });
  const brokeBody = await broke.json();
  check("an OpenAI account with no credits answers 503 'no-credits', so the phone uses its own voice", broke.status === 503 && brokeBody.reason === "no-credits", `${broke.status} ${JSON.stringify(brokeBody)}`);
  stub.speech = "ok";

  // Speech and the food photos count apart, both ways.
  const ip = "10.9.0.1";
  await db.query("delete from ai_usage");
  await db.query("insert into ai_usage (id, ip, route) select gen_random_uuid()::text, 'other', 'analyze-food' from generate_series(1, 200)");
  check("a food day used up does not stop the voice", (await post("/api/voice/say", { text: "Go." }, { cookie, "x-real-ip": ip })).status === 200);
  await db.query("delete from ai_usage");
  await db.query("insert into ai_usage (id, ip, route) select gen_random_uuid()::text, 'other', 'speech' from generate_series(1, 1200)");
  check("the voice's day used up stops the voice", (await post("/api/voice/say", { text: "Go." }, { cookie, "x-real-ip": ip })).status === 429);
  const mark = serverLog.length;
  const food = await post("/api/food-suggestions", { remainingCalories: 600, caloriesGoal: 2000 }, { cookie, "x-real-ip": ip });
  check("and does not stop the food suggestions", food.status !== 429, food.status);
  await wait(300);
  foodLog = serverLog.slice(mark); // it then fails at the stand-in, which has no chat endpoint: expected
  await db.query("delete from ai_usage");

  // Claude's lines: a number that is not the plan's own is never spoken; only today's exact plan is taken.
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long" }).format(new Date()).toLowerCase();
  const planFor = (names) => names.map((name) => ({ name, reps: "8-12", bodyweight: false, last: null, levelUp: false, sets: [{ load: 15, reps: 8 }, { load: 15, reps: 8 }] }));
  const probe = await post("/api/voice/script", { plan: planFor(["Goblet Squat"]) }, { cookie, "x-tz": "Africa/Lagos" });
  check("a plan that is only part of today's workout is refused", weekday !== "monday" || probe.status === 400, `${weekday} ${probe.status}`);
  if (weekday === "monday") {
    const monday = ["Goblet Squat", "DB Walking Lunge", "DB Romanian Deadlift", "DB Standing Calf Raise", "Dead Bug"];
    stub.badFor = "DB Walking Lunge";
    const full = await post("/api/voice/script", { plan: planFor(monday) }, { cookie, "x-tz": "Africa/Lagos" });
    const fj = await full.json();
    stub.badFor = null;
    check("a line with numbers Claude made up is dropped, and says why; the rest are kept", full.status === 200 && fj.lines && !("DB Walking Lunge" in fj.lines) && "Goblet Squat" in fj.lines && /^number /.test(fj.dropped?.["DB Walking Lunge"] ?? ""), JSON.stringify(fj.dropped ?? fj).slice(0, 160));
    await db.query("delete from coach_usage");
    stub.claude.length = 0;
  }

  // ── The browser: what is said, when, with which numbers ──
  browser = await webkit.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Africa/Lagos", serviceWorkers: "block" });
  await ctx.addCookies([{ name: "siege_session", value: cookie.split("=")[1], url: BASE }]);
  await ctx.addInitScript(() => {
    window.__spoken = [];
    window.__device = [];
    window.__plays = [];
    window.__wake = 0;
    window.__wakeReleased = 0;
    window.addEventListener("siege:voice", (e) => window.__spoken.push(e.detail.text));
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push(String(this.src).slice(0, 5));
      if (window.__stallNext && String(this.src).startsWith("blob:")) {
        window.__stallNext = false;
        return Promise.resolve(); // plays, and never ends
      }
      queueMicrotask(() => this.dispatchEvent(new Event("ended")));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {};
    // The whole object, not its methods: WebKit keeps its own speak() when only the method is replaced.
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: (u) => {
          if (u.text.trim()) window.__device.push(u.text);
          queueMicrotask(() => u.onend?.(new Event("end")));
        },
        cancel: () => {},
        getVoices: () => [],
      },
    });
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          window.__wake++;
          const t = new EventTarget();
          t.release = async () => {
            window.__wakeReleased++;
            t.dispatchEvent(new Event("release"));
          };
          return t;
        },
      },
    });
    Object.defineProperty(navigator, "audioSession", { configurable: true, value: { type: "auto" } });
  });
  const page = await ctx.newPage();
  const voiceCalls = [];
  page.on("request", (q) => {
    if (q.url().includes("/api/voice/")) voiceCalls.push(new URL(q.url()).pathname);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
  await page.clock.install();
  const spoken = () => page.evaluate(() => window.__spoken.slice());
  const waitSpoken = async (n, ms = 8000) => {
    for (let t = 0; t < ms; t += 100) {
      if ((await page.evaluate(() => window.__spoken.length)) >= n) return true;
      await page.clock.runFor(50);
      await wait(50);
    }
    return false;
  };
  const tap = async (loc) => {
    await loc.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await loc.click();
  };

  // The control: signed in, two pages, no tap: nothing paid is called.
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
  await wait(800);
  // A tap before React has hydrated the card does nothing: wait until the set buttons carry their handlers.
  await page.waitForFunction(() => {
    const b = document.querySelector("button[aria-label='Mark set done']");
    return Boolean(b && Object.keys(b).some((k) => k.startsWith("__reactProps")));
  });
  check("signed in, pages open, no tap: no voice call at all", voiceCalls.length === 0, voiceCalls.join(","));

  // Without a session, the rest timer is the card's own, as before.
  const firstDone = page.getByRole("button", { name: "Mark set done" }).first();
  await tap(firstDone);
  await wait(500);
  const restPill = await page.getByRole("button", { name: "skip rest" }).count();
  check("without a session a ticked set starts the card's own rest timer, and no voice call", restPill === 1 && voiceCalls.length === 0, `${restPill} ${voiceCalls.join(",")}`);
  await tap(page.getByRole("button", { name: "skip rest" }));
  await tap(page.getByRole("button", { name: "Mark set not done" }).first());
  await wait(500);

  // Start.
  const startBtn = page.getByRole("button", { name: /coach me through it/i });
  check("today's workout offers the voice coach", (await startBtn.count()) === 1);
  const shown = await page.evaluate(() => {
    const row = document.querySelector("button[aria-label='Mark set done']")?.closest("div.flex");
    return row ? [...row.querySelectorAll("span.font-bold.tabular-nums")].map((s) => s.textContent) : [];
  });
  await tap(startBtn);
  await waitSpoken(3);
  let s = await spoken();
  const plan = stub.claude.at(-1);
  const names = [...String(plan?.messages?.[0]?.content ?? "").matchAll(/^- (.+?): /gm)].map((m) => m[1]);
  check("it opens with today's focus and its number of exercises", (s[0] ?? "").endsWith(`. ${names.length} exercise${names.length === 1 ? "" : "s"}.`) && names.length > 0, s[0]);
  check("Claude was asked once, with the card's own numbers, effort low, as structured output", stub.claude.length === 1 && names.length >= 3 && plan.output_config?.effort === "low" && plan.output_config?.format?.type === "json_schema" && plan.model === "claude-opus-5-5", `${names.join(",")} ${JSON.stringify(plan?.output_config ?? {}).slice(0, 80)}`);
  check("the first exercise's line is Claude's, with its dash turned into a comma", (s[1] ?? "").includes("Stand-in line, hold the tempo.") && !(s[1] ?? "").includes("\u2014"), s[1]);
  const [shownLoad, shownReps] = shown;
  check("the first set call says exactly what the screen shows", s[2] === `Set 1 of ${(s[2] ?? "").match(/of (\d+)/)?.[1]}. ${shownLoad} kilos, ${shownReps} reps. When you're ready.`, `${s[2]} | screen ${shown.join("/")}`);
  const rep = (await db.query("select data from voice_report order by at desc limit 1")).rows[0]?.data;
  check("the session reported itself: audio unlocked, screen held, sound set to play over music, first line played", rep?.unlocked === true && rep.firstPlay === "ended" && rep.wakeLock === "held" && rep.audioSession === "ambient" && rep.natural === true, JSON.stringify(rep));
  check("the lines were spoken by the natural voice, not the phone's", (await page.evaluate(() => window.__device.length)) === 0 && (await page.evaluate(() => window.__plays.filter((p) => p === "blob:").length)) >= 3);

  // A set, a rest, ten seconds, the next set.
  const n0 = s.length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(n0 + 1);
  s = await spoken();
  check("a ticked set: rest, 90 seconds", s[n0] === "Rest. 90 seconds.", s[n0]);
  await page.clock.fastForward(80_500);
  await waitSpoken(n0 + 2);
  s = await spoken();
  check("ten seconds before the end: 'Ten seconds.'", s[n0 + 1] === "Ten seconds.", s.slice(n0).join(" | "));
  await page.clock.fastForward(10_000);
  await waitSpoken(n0 + 3);
  s = await spoken();
  check("at the end: the next set, go", /^Set 2 of \d+\. .+ Go\.$/.test(s[n0 + 2] ?? ""), s[n0 + 2]);

  // Skip, and +30s.
  const n1 = s.length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(n1 + 1);
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" }));
  await waitSpoken(n1 + 2);
  s = await spoken();
  check("skipping the rest calls the next set at once, with no ten seconds", /^Set 3 of \d+\./.test(s[n1 + 1] ?? "") && !s.slice(n1).includes("Ten seconds."), s.slice(n1).join(" | "));
  const n2 = s.length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(n2 + 1);
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "+30s" }));
  await waitSpoken(n2 + 2);
  s = await spoken();
  const left = await page.getByRole("region", { name: "Voice coach" }).locator("[aria-label$='seconds of rest left']").getAttribute("aria-label");
  check("+30s says so, and the rest grows to two minutes", s[n2 + 1] === "30 more seconds." && /^1[12]\d seconds/.test(left ?? ""), `${s[n2 + 1]} | ${left}`);

  // A frozen page (he went to his music app): one jump past the end gives the set call once, no backlog.
  await page.clock.fastForward(300_000);
  await waitSpoken(n2 + 3);
  await wait(400);
  s = await spoken();
  check("after the page froze through the rest: just the set call, no 'Ten seconds.'", /^Last set\./.test(s[n2 + 2] ?? "") && s.slice(n2 + 2).length === 1, s.slice(n2).join(" | "));

  // The last set of the first exercise: the rest, then the next exercise's line.
  const n3 = s.length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(n3 + 2);
  s = await spoken();
  check("the next exercise is introduced during the rest, in Claude's line", s[n3] === "Rest. 90 seconds." && (s[n3 + 1] ?? "").includes(names[1]?.replace(/^DB /, "") ?? "?"), s.slice(n3).join(" | "));

  // A set on another day, mid-session: timed as a rest, never spoken, and today's numbers untouched.
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" }));
  await waitSpoken((await spoken()).length + 1);
  await page.clock.runFor(2000);
  const callBefore = (await spoken()).at(-1);
  const k = (await spoken()).length;
  await tap(page.getByRole("button", { name: /^tuesday/ }));
  await wait(800);
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await wait(600);
  await page.clock.fastForward(100_000);
  await wait(400);
  await page.clock.runFor(1000);
  const afterOther = (await spoken()).slice(k);
  check("a set ticked on another day mid-session is timed but never spoken", afterOther.length === 0, afterOther.join(" | "));
  await tap(page.getByRole("button", { name: /^monday/ }));
  await wait(800);
  const k2 = (await spoken()).length;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(k2 + 1);
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" }));
  await waitSpoken(k2 + 2);
  const callAfter = (await spoken()).at(-1);
  check("and back on today, the next call follows today's own sets", /^Set 2 of 3\./.test(callAfter ?? "") && /^Set 1 of 3\./.test(callBefore ?? ""), `${callBefore} -> ${callAfter}`);
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(k2 + 3);

  // Mute: captions go on, nothing more is fetched or played. (Lines already asked for may still land: a
  // caption shows as its line starts, before its clip arrives, so the count is taken once they have.)
  for (let prev = -1; prev !== stub.said.length; ) {
    prev = stub.said.length;
    await wait(500);
  }
  const saidBefore = stub.said.length;
  await tap(page.getByRole("button", { name: "Mute the coach" }));
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" }));
  await waitSpoken(n3 + 3);
  await page.clock.runFor(2000);
  s = await spoken();
  const caption = await page.getByTestId("voice-caption").textContent();
  check("muted: the caption shows the line, nothing is fetched", stub.said.length === saidBefore && caption === s.at(-1), `${stub.said.length - saidBefore} ${caption}`);
  await tap(page.getByRole("button", { name: "Unmute the coach" }));

  // A set whose save fails: the screen puts it back, and so does the coach, which calls it again.
  let failNextWrite = false;
  await page.route("**/api/data", (route) => {
    const body = route.request().postData();
    if (failNextWrite && route.request().method() === "POST" && (body == null || body.includes('"upsertSet"'))) {
      failNextWrite = false;
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "stand-in failure" }) });
    }
    return route.continue();
  });
  const callBeforeFail = (await spoken()).at(-1);
  const f0 = (await spoken()).length;
  failNextWrite = true;
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await waitSpoken(f0 + 1);
  await wait(800);
  await tap(page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" }));
  await waitSpoken(f0 + 2);
  const callAfterFail = (await spoken()).at(-1);
  check("a failed save is undone in the coach too: it calls the same set again", failNextWrite === false && callAfterFail === callBeforeFail, `${callBeforeFail} -> ${callAfterFail}`);
  await page.unroute("**/api/data");

  // The layout with the bar, a rest, and a sheet open, at 390 and 360.
  await tap(page.getByRole("button", { name: "Mark set done" }).first());
  await wait(300);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 780 });
    await wait(300);
    await page.screenshot({ path: `${tmpdir()}/siege-voice-${width}.png` });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const bar = await page.getByRole("region", { name: "Voice coach" }).boundingBox();
    check(`${width}px: the page fits, the bar sits under the header inside the screen`, fits && bar && bar.x >= 0 && bar.x + bar.width <= width && bar.y >= 50, JSON.stringify(bar));
  }
  await tap(page.getByRole("button", { name: /guide and progress/ }).first());
  await wait(500);
  await page.screenshot({ path: `${tmpdir()}/siege-voice-sheet.png` });
  const sheetOnTop = await page.evaluate(() => {
    const bar = document.querySelector("[aria-label='Voice coach']")?.getBoundingClientRect();
    const hit = bar && document.elementFromPoint(bar.x + bar.width / 2, bar.y + bar.height / 2);
    return Boolean(hit?.closest("[role=dialog]") || !hit?.closest("[aria-label='Voice coach']"));
  });
  check("an open sheet sits above the coach bar", sheetOnTop);
  await page.getByRole("button", { name: "Close" }).first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await wait(300);

  // End, then start again: the day's lines are reused, not paid for twice.
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  await wait(300);
  const ended = await page.evaluate(() => ({ released: window.__wakeReleased, session: navigator.audioSession.type }));
  check("End: the bar goes, the screen is let go, the music back to normal", (await page.getByRole("region", { name: "Voice coach" }).count()) === 0 && ended.released >= 1 && ended.session === "auto", JSON.stringify(ended));
  const claudeBefore = stub.claude.length;
  const m0 = (await spoken()).length;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await waitSpoken(m0 + 3);
  check("starting again the same day reuses the day's lines: Claude is not asked twice", stub.claude.length === claudeBefore, stub.claude.length - claudeBefore);

  // A changed plan is not served yesterday's numbers: new lines are written.
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  await tap(page.getByRole("button", { name: "increase kg" }).last());
  await wait(800);
  const askedBefore = stub.claude.length;
  const c0 = (await spoken()).length;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await waitSpoken(c0 + 3);
  check("after a load changes, starting again asks Claude for new lines", stub.claude.length === askedBefore + 1, stub.claude.length - askedBefore);

  // End while a line is still being fetched, and start at once: the new session is not left silent.
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  stub.speechDelay = 1500;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await wait(150);
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  const r0 = (await spoken()).length;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  const spokeAfterRestart = await waitSpoken(r0 + 3, 12_000);
  stub.speechDelay = 0;
  check("ending mid-fetch and starting again at once: the new session speaks", spokeAfterRestart, (await spoken()).slice(r0).join(" | "));

  // A clip that stalls is stopped and said in the phone's own voice; the session goes on.
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  await page.evaluate(() => {
    window.__stallNext = true;
  });
  const dv0 = await page.evaluate(() => window.__device.length);
  const t0 = (await spoken()).length;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await waitSpoken(t0 + 1);
  await page.clock.runFor(20_000);
  await waitSpoken(t0 + 3);
  const stalled = await page.evaluate(() => window.__device.slice());
  check("a stalled clip falls back to the phone's own voice, and the session goes on", stalled.length > dv0 && stalled.at(-1) === (await spoken())[t0] && (await spoken()).length >= t0 + 3, `${stalled.slice(dv0).join(" | ")}`);

  // No credits: the phone's own voice takes over, and says why.
  await tap(page.getByRole("button", { name: "End the voice coach" }));
  stub.speech = "nocredits";
  const d0 = await page.evaluate(() => window.__device.length);
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await waitSpoken(m0 + 6);
  await wait(300);
  const note = await page.getByRole("region", { name: "Voice coach" }).textContent();
  const dev = await page.evaluate(() => window.__device.slice());
  check("no credits: the lines are said in the phone's own voice, and the bar says why", dev.length > d0 && /OpenAI account has no credits/.test(note ?? ""), `${dev.length - d0} ${note?.slice(0, 120)}`);
  const rep2 = (await db.query("select data from voice_report order by at desc limit 1")).rows[0]?.data;
  check("and the report says so", rep2?.natural === false && rep2.naturalReason === "no-credits" && rep2.firstPlay === "device-voice", JSON.stringify(rep2));
  stub.speech = "ok";
  await tap(page.getByRole("button", { name: "End the voice coach" }));

  // The coach switched off: set calls only, and the bar says why.
  await db.query("update user_profiles set coach_enabled = false where id = 'default-user'");
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("siege-voice-lines")).forEach((k) => localStorage.removeItem(k)));
  const m1 = (await spoken()).length;
  await tap(page.getByRole("button", { name: /coach me through it/i }));
  await waitSpoken(m1 + 3);
  await wait(300);
  s = await spoken();
  const offNote = await page.getByRole("region", { name: "Voice coach" }).textContent();
  check("coach off: the session runs on set calls, the exercise's line is the plain one, and the bar says why", !s.slice(m1).some((l) => l.includes("Stand-in")) && /Set calls only today\. The coach is off/.test(offNote ?? ""), `${s.slice(m1).join(" | ")} || ${offNote?.slice(0, 100)}`);
  await db.query("update user_profiles set coach_enabled = $1 where id = 'default-user'", [savedProfile.coach_enabled]);

  // To the end: the wrap-up from what was logged, then the bar goes.
  for (let i = 0; i < 40; i++) {
    const next = page.getByRole("button", { name: "Mark set done" }).first();
    if (!(await next.count())) break;
    await tap(next);
    await wait(150);
    const skip = page.getByRole("region", { name: "Voice coach" }).getByRole("button", { name: "skip rest" });
    if (await skip.count()) await skip.click();
    await page.clock.runFor(200);
  }
  await waitSpoken((await spoken()).length + 1, 3000);
  await page.clock.runFor(3000);
  s = await spoken();
  check("the last set brings the wrap-up from what he logged", /^That's .+ done\. \d+ sets\./.test(s.at(-1) ?? ""), s.at(-1));
  // Then the review: asked once the last set's effort is in, or after 15 seconds without it, and said.
  await page.clock.fastForward(16_000);
  let reviewed = false;
  for (let i = 0; i < 100 && !reviewed; i++) {
    await page.clock.runFor(200);
    await wait(50);
    reviewed = (await spoken()).at(-1) === "Stand-in review.";
  }
  check("then the review is asked once and said", reviewed && stub.reviews.length === 1, `${stub.reviews.length} | ${(await spoken()).slice(-2).join(" | ")}`);
  // In steps, not one jump: the bar's last five seconds start only once the review has finished playing.
  let gone = false;
  for (let i = 0; i < 120 && !gone; i++) {
    await page.clock.runFor(100);
    await wait(25);
    gone = (await page.getByRole("region", { name: "Voice coach" }).count()) === 0;
  }
  check("and the bar leaves on its own", gone);

  check("no script error on the page", errors.length === 0, errors.join(" | "));
  const all = (await spoken()).join(" ");
  check("no dash in anything said or captioned", !/[\u2013\u2014]/.test(all));
} catch (e) {
  check("the run finished", false, e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e);
  const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
  if (pages[0]) {
    await pages[0].screenshot({ path: `${tmpdir()}/siege-voice-failed.png` }).catch(() => {});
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
  const errs = serverLog.replace(foodLog, "").split("\n").filter((l) => /error|unhandled/i.test(l));
  out(`server log, unexpected errors: ${errs.length ? errs.slice(0, 5).join(" | ") : "none"}`);
  out(`${results.filter(Boolean).length}/${results.length} passed`);
  writeFileSync(`${tmpdir()}/siege-e2e-voice.log`, lines.join("\n"));
}
