// Every write the screens make, made through the screens themselves (Safari's engine, phone width), against
// a local copy of the database. Fails on any data request the server refuses, and lists which data
// functions the screens exercised. DATABASE_URL=postgresql://... node scripts/e2e-ui-writes.mjs (build first)
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
const req = createRequire("/Users/anthonyazekwoh/dev/atelier/package.json");
const { webkit } = req("playwright-core");
const pg = req("pg");

const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) throw new Error("Set DATABASE_URL to a local test database.");
const PORT = 3247;
const BASE = `http://localhost:${PORT}`;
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

const app = spawn("node_modules/.bin/next", ["start", "-p", String(PORT)], { env: { ...process.env, DATABASE_URL: DB }, stdio: "ignore", detached: true });
const stopServer = (sig) => {
  try {
    process.kill(-app.pid, sig);
  } catch {}
};
process.on("exit", () => stopServer("SIGKILL"));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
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
const paired = await fetch(`${BASE}/api/auth/pair`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ code, label: "UI writes" }) });
const token = (paired.headers.get("set-cookie") ?? "").split(";")[0].split("=")[1];

const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Africa/Lagos", serviceWorkers: "block" });
ctx.setDefaultTimeout(8000);
await ctx.addCookies([{ name: "siege_session", value: token, url: BASE }]);
const page = await ctx.newPage();
const calls = [];
const refused = [];
const thrown = [];
page.on("response", async (s) => {
  if (!s.url().endsWith("/api/data")) return;
  const fn = (s.request().postData() ?? "").match(/"fn":"(\w+)"/)?.[1] ?? "?";
  calls.push(fn);
  if (s.status() >= 400) refused.push(`${fn} ${s.status()} ${(await s.text().catch(() => "")).slice(0, 120)}`);
});
page.on("pageerror", (e) => thrown.push(e.message.slice(0, 120)));

const dialog = () => page.getByRole("dialog").last();
const fieldsOf = async () =>
  dialog()
    .locator("input, select, textarea, button")
    .evaluateAll((els) => els.map((e) => `${e.tagName.toLowerCase()}${e.type ? ":" + e.type : ""}[${(e.getAttribute("aria-label") || e.innerText || e.getAttribute("placeholder") || e.id || "").replace(/\s+/g, " ").trim().slice(0, 30)}]`));
// The dialog's main action: its last enabled button that is not a way out.
const submitDialog = async () => {
  const buttons = dialog().locator("button:not([disabled])");
  const n = await buttons.count();
  for (let i = n - 1; i >= 0; i--) {
    const label = ((await buttons.nth(i).getAttribute("aria-label")) || (await buttons.nth(i).innerText())).trim();
    if (!/close|cancel|back|^x$|remove photo|add photo|replace photo/i.test(label) && label) {
      await buttons.nth(i).click();
      return label;
    }
  }
  return null;
};
const before = () => calls.length;
const step = async (name, fn, expect) => {
  const n = before();
  try {
    const note = await fn({ timeout: 8000 });
    await wait(1200);
    const made = calls.slice(n);
    const ok = expect.every((f) => made.includes(f));
    check(`${name}: ${expect.join(" + ")}`, ok, `${made.join(",") || "no data calls"}${note ? ` | ${note}` : ""}`);
  } catch (e) {
    check(`${name}: ${expect.join(" + ")}`, false, `${e.message.split("\n")[0]} | made ${calls.slice(n).join(",") || "nothing"}`);
    await page.screenshot({ path: `${tmpdir()}/siege-ui-fail-${results.length}.png` }).catch(() => {});
    await page.keyboard.press("Escape").catch(() => {});
  }
};

try {
  // A tap as a person makes it: the control brought to the middle of the screen (clear of the floating nav), then pressed.
  const tap = async (loc) => {
    await loc.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await loc.click();
  };
  const sheetSave = () => page.getByRole("dialog").last().locator("button.w-full").last(); // the Mind sheets' Save

  // ── Home ──
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await step("Home, fruit", async () => tap(page.getByRole("switch", { name: /fruit eaten today/i })), ["toggleFruit"]);
  await step("Home, a bottle of water", async () => tap(page.locator("section", { has: page.getByRole("heading", { name: /hydration/i }) }).locator(".cursor-pointer").first()), ["updateWater"]);
  await step(
    "Home, steps",
    async () => {
      await tap(page.getByRole("button", { name: /steps/i }).first());
      const box = page.getByLabel("Step count");
      await box.fill("8421");
      await box.press("Enter");
    },
    ["updateSteps"],
  );
  await step(
    "Home, a custom meal",
    async () => {
      await tap(page.getByRole("button", { name: /log food/i }));
      await page.getByRole("dialog").getByRole("button", { name: /custom meal/i }).click();
      await wait(500);
      const f = await fieldsOf();
      const inputs = dialog().locator("input:not([type=file]):not([type=checkbox]):not([type=search])");
      const n = await inputs.count();
      const numbers = ["450", "20", "60", "10"];
      for (let i = 0, v = 0; i < n; i++) {
        const type = await inputs.nth(i).getAttribute("type");
        await inputs.nth(i).fill(type === "number" ? numbers[Math.min(v++, 3)] : "UI test rice");
      }
      const used = await submitDialog();
      return `${f.join(" ")} -> ${used}`;
    },
    ["addMeal"],
  );

  // ── Nutrition ──
  await page.goto(`${BASE}/nutrition`, { waitUntil: "networkidle" });
  await step("Nutrition, delete that meal", async () => tap(page.getByRole("button", { name: /delete ui test rice/i })), ["deleteMeal"]);

  // ── Today's workout ──
  await page.goto(`${BASE}/schedule`, { waitUntil: "networkidle" });
  await step("Workout, more load", async () => tap(page.getByRole("button", { name: "increase kg" }).first()), ["upsertSet"]);
  await step("Workout, more reps", async () => tap(page.getByRole("button", { name: "increase reps" }).first()), ["upsertSet"]);
  await step("Workout, set done", async () => tap(page.getByRole("button", { name: "Mark set done" }).first()), ["upsertSet"]);
  await step("Workout, set undone", async () => tap(page.getByRole("button", { name: /mark set (not )?done|undo/i }).first()), ["upsertSet"]);
  const boxes = page.locator("input[type=checkbox]");
  const nBoxes = await boxes.count();
  for (let i = 0; i < nBoxes; i++) {
    // A checkbox styled away from view is pressed the way its label presses it.
    await step(`Schedule, walk ${i + 1} on`, async () => boxes.nth(i).evaluate((e) => e.click()), [i === 0 ? "toggleMorningWalk" : "toggleEveningWalk"]);
    await step(`Schedule, walk ${i + 1} off`, async () => boxes.nth(i).evaluate((e) => e.click()), [i === 0 ? "toggleMorningWalk" : "toggleEveningWalk"]);
  }

  // ── Mind ──
  await page.goto(`${BASE}/mind`, { waitUntil: "networkidle" });
  await step("Mind, minimum win on", async () => tap(page.getByRole("switch", { name: /minimum win mode/i })), ["toggleMinimumWinMode"]);
  await step("Mind, minimum win off", async () => tap(page.getByRole("switch", { name: /minimum win mode/i })), ["toggleMinimumWinMode"]);
  await step("Mind, start a block", async () => tap(page.getByRole("button", { name: "Start Daily Planning" })), ["addMindEntry"]);
  await step(
    "Mind, complete it through the sheet",
    async () => {
      await tap(page.getByRole("button", { name: "Complete Daily Planning" }));
      await wait(500);
      await sheetSave().click(); // pressed where a person presses it: Playwright refuses if the nav covers it
    },
    ["updateMindEntry"],
  );
  await step(
    "Mind, quick-log a fundamental",
    async () => {
      await tap(page.getByRole("button", { name: /^Gesture/ }).first());
      await wait(500);
      await sheetSave().click();
    },
    ["addMindEntry", "updateMindEntry"],
  );

  // ── Progress ──
  await page.goto(`${BASE}/progress`, { waitUntil: "networkidle" });
  await step(
    "Progress, a weigh-in",
    async () => {
      await tap(page.getByRole("button", { name: "Log Weight" }));
      await tap(page.getByRole("button", { name: "Increase weight by 0.1kg" }));
      await tap(page.getByRole("button", { name: "Save weight" }));
    },
    ["logWeight"],
  );

  // ── Settings ──
  await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
  const numbers = page.locator("input[type=number]");
  const save = () => tap(page.getByRole("button", { name: "Save Changes" }));
  await step(
    "Settings, change the protein floor and save",
    async () => {
      const n = await numbers.count();
      for (let i = 0; i < n; i++) if ((await numbers.nth(i).inputValue()) === "272") await numbers.nth(i).fill("180");
      await save();
    },
    ["updateUserProfile"],
  );
  await step("Settings, start today, then save", async () => (await tap(page.getByRole("button", { name: "Start today" })), save()), ["updateUserProfile"]);
  await step("Settings, clear the start date and save", async () => (await page.locator("input[type=date]").first().fill(""), save()), ["updateUserProfile"]);
  await step("Settings, asthma on and save", async () => (await tap(page.getByRole("switch", { name: /has asthma/i })), save()), ["updateUserProfile"]);
  await step("Settings, tonight check-in toggled and save", async () => (await tap(page.getByRole("switch", { name: /tonight check-in/i })), save()), ["updateUserProfile"]);
  await step("Settings, coach off, limit saved", async () => (await tap(page.getByRole("checkbox", { name: /coach on/i })), tap(page.getByRole("button", { name: "Save limit" }))), ["updateUserProfile"]);

  check("no data request was refused, on any screen", refused.length === 0, refused.join(" | "));
  check("no script error on any screen", thrown.length === 0, thrown.join(" | "));
  out(`data functions the screens exercised: ${[...new Set(calls)].sort().join(", ")}`);
} catch (e) {
  check("the run finished", false, e?.stack?.split("\n").slice(0, 3).join(" | ") ?? e);
} finally {
  await browser.close().catch(() => {});
  await db.end().catch(() => {});
  stopServer("SIGTERM");
  await wait(1500);
  stopServer("SIGKILL");
  out(`${results.filter(Boolean).length}/${results.length} passed`);
  writeFileSync(`${tmpdir()}/siege-e2e-ui-writes.log`, lines.join("\n"));
}
