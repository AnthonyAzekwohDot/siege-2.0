# Deploying Siege

**Production is deployed from a local clone with the CLI** (`~/dev/siege-2.0`). The Vercel project `siege-2.0` (team `anthonys-projects-09dd0659`) has no Git link: merging on GitHub deploys nothing.

1. `npx tsc --noEmit -p .` is clean and `npm run build` passes.
2. Tests, against a **local copy** of the database, never production (Vercel connected the same Neon database to production, preview and development): `createdb -h localhost -p 54329 -U postgres siege`, load an export, `DATABASE_URL=postgresql://postgres@localhost:54329/siege node scripts/migrate.mjs`, then `node scripts/e2e-port.mjs` (41 checks), `node scripts/e2e-hardening.mjs` (a stand-in Claude API, nothing billed), `node scripts/e2e-ui-writes.mjs` (every write made through the screens, failing on any refused request), `node scripts/e2e-voice.mjs` (the voice coach, stand-ins for Claude and OpenAI, nothing billed; 47 checks), `node scripts/e2e-assess.mjs` (the coach's review and the effort tap, the same stand-ins; 58 checks, needs today to be a Monday in Lagos, since its fixture is Lower A), `node scripts/e2e-gym.mjs` (the Home or Gym switch, a stand-in Claude; 34 checks, any weekday) and `node scripts/e2e-review.mjs` (set `ANTHROPIC_API_KEY` for its two real coach questions, about 6 cents). Each prints `N/N passed`; use a fresh copy for each, since they change the data.
3. Migrations first, if any are new: `DATABASE_URL=<DATABASE_URL_UNPOOLED from .env.local> node scripts/migrate.mjs`. They are additive, so the running deployment keeps working.
4. `vercel deploy --prod --scope anthonys-projects-09dd0659`.
5. Check, with `CRON_SECRET`: `/api/cron/coach-probe` answers `ok: true` and its `key` matches `shasum -a 256 < ~/.config/atelier/anthropic.key | cut -c1-8`. Without a session, `POST /api/data` answers 401 and `/` redirects to `/pair`.

## Where things are

- **Data:** Neon `siege-db` (free plan, London), through the Vercel integration (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`). Moved from Supabase on 16 Nov 2026; the old Supabase project (`gjrgppofyxjnqjennout`) is paused, restorable until about 2 Feb 2027, and the export is in `~/.config/siege/export-2026-11-16`.
- **Photos:** private Vercel Blob store `siege-artefacts` (London), served only to signed-in devices through `/api/artefacts/<path>`.
- **Functions** run in `lhr1`, beside the database.
- **Server-only data:** the browser calls `POST /api/data {fn, args}`; the functions are in `src/server/queries.ts`. Writes run as one transaction under a single writer lock (`src/server/db.ts`), arguments are checked (`src/server/validate.ts`).

## Home or gym

The Workout page's switch chooses the plan for the day on screen: the home plan (`WORKOUT_SCHEDULE`, dumbbells) or the gym plan (`GYM_SCHEDULE`, the same week with barbell, cable and machine lifts in the same slots; both in `src/lib/constants.ts`). Every reader of the programme goes through `planFor(place, weekday)`. A day's place is `daily_logs.place`, else `user_profiles.training_place` (the place last chosen), else home (`resolvePlace`). Each saved set carries the plan it was saved from and fixes its day to it, so a trained day never moves when the switch changes later; a set from an app cached before the switch names no place and makes an unchosen day home. The column defaults to `home` for a deployment that names no place when it inserts; this one inserts null on purpose. Logs are keyed by lift name: a lift that is the same in both plans shares one history, a gym-only lift has its own. A gym lift has no animated figure unless the figure draws it truthfully (only Incline DB Press does). To swap a gym lift, edit `GYM_LIFTS` and its entry in `src/lib/exercise-guide.ts`.

```sql
select date, place, (select training_place from user_profiles where id = 'default-user') as last_chosen from daily_logs order by date desc limit 7;
```

## The voice coach

"Coach me through it" on today's workout. The phone builds the set calls, rest lines and wrap-up from the card's own numbers (`src/lib/voice/lines.ts`); Claude writes one line per exercise once a day (`/api/voice/script`, the coach's monthly budget, kept on the phone for the day); OpenAI's `gpt-4o-mini-tts` speaks (`/api/voice/say`, its own allowance: 300 lines an hour from one address, 1,200 a day, `ai_usage` rows with route `speech`, apart from the food routes' 200 a day). With no OpenAI credits, or no answer, the phone's own voice says the lines. Every session start reports what the phone could do:

```sql
select at, device, data from voice_report order by at desc limit 5;
```

`unlocked` (sound started from the tap), `firstPlay` (`ended` is the natural voice heard to its end), `wakeLock` (`held`: the screen stays on), `audioSession` (`ambient`: it plays over his music and the ringer switch mutes it; WebKit maps `transient` and `ambient` to AVAudioSessionCategoryAmbient, `playback` to Playback, which plays through silent mode but stops his music, and no type lowers other apps' audio), `natural` and `naturalReason`. Desktop tests prove the logic, not an iPhone's speaker: only these reports and his ears do.

## The coach's review of a session

After a ticked set, the rest bar asks how hard it was: Easy (3 or more reps left), Hard (1 to 2), All out (none). The answer is saved on the set as `rpe` (7, 8.5, 10; `src/lib/effort.ts`) by `rateSet`, in the same queue as the tick and only into a set still done, so a tick that failed is never ticked by its effort; the tick stamps `doneAt` (an edit later moves `ts`, never `doneAt`, so the time between ticks is the set plus its rest). When the day's last set goes in, the phone waits up to 15 seconds for that set's effort and for every save to land; if the last tick did not save, nothing is asked. Otherwise it asks `POST /api/coach/review {date}`. The server reads the day from the database, works out every number (`src/lib/session-facts.ts`: each set against the plan and the previous session, reps falling across sets, records, the time between ticks, the app's own next step), and Claude writes only the judgement (`src/server/coach/review.ts`: Opus 5.5, effort low, the coach's monthly budget). A sentence carrying a number the facts do not hold (a lift's sentence: that lift's own numbers; numbers in words are read as digits; no percentages or clock times) is dropped and named in `dropped`. The check is a guard, not a proof: a number the facts hold elsewhere can still be misplaced. The voice coach says `spoken` after its wrap-up; the card under the day's lifts shows the rest. `basis` is every fact the review judged except the times between ticks: the same facts return the stored review unpaid (un-ticking and re-ticking a set changes nothing), changed ones can be reviewed again. One review is written at a time per day (`pending_token`: only that attempt may store or clear), at most four attempts a day, and an attempt the API turned away unrun counts for neither money nor attempts. Real cost on 16 Nov: 2.3 to 2.7 cents a review, 7 to 9 seconds. The chat coach's record carries the last workout set by set and its review.

```sql
select day, review->>'verdict' as verdict, review->'dropped' as dropped, cost_micros, generations from session_review order by day desc limit 5;
```

## Signing in a device

Every device signs in once. On a device already signed in: Settings, Devices, Add a device, then type the code on the new one (ten minutes, works once). With no device to hand:

```bash
DATABASE_URL=<DATABASE_URL_UNPOOLED from .env.local> node scripts/pair-link.mjs
open -a Safari "$(cat ~/.config/siege/pair-link.txt)"
```

The link works once, for 30 minutes, and is never printed. The iPhone's installed app keeps its own cookies: sign in inside it, with a code from another device.

## Environment (production)

| Variable | What |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | Neon, set by the integration |
| `BLOB_READ_WRITE_TOKEN` | the `siege-artefacts` store, set by its connection |
| `ANTHROPIC_API_KEY` | the coach (sensitive). Today the same key as ATELIER (`59712a10`); a dedicated key is a REST update and a deploy |
| `OPENAI_API_KEY` | food photos and suggestions, and the voice coach's natural voice. With no credits on the account, food photos fail and the voice falls back to the phone's own |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | web push |
| `CRON_SECRET` | the daily notification cron and the probes |

`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are no longer read and can be removed.

## Traps

- **Old deployments share the database.** Each one's own address (`siege-20-<id>-anthonys-projects-09dd0659.vercel.app`) runs its own code against the same Neon data. They are behind Vercel Authentication (Standard Protection), checked 401 on 16 Nov 2026. If that protection is ever turned off, delete superseded deployments first.
- **A glass card's backdrop blur makes the card the frame for `position: fixed` and a stacking context of its own.** An overlay or pinned bar inside one scrolls with the card and sits under the nav whatever its z-index. Every overlay and the rest pill render on the page body through `Portal` (`src/components/ui/portal.tsx`).
- **Every modal layer is `z-[60]`, above the nav (`z-50`).** At the same z-index the nav, coming later in the page, covered the bottom of sheets (the Mind Save button, Custom meal).

- **Vercel CLI 56 `env add` stores an empty value.** Set variables through the REST API.
- **`.env.local` quotes its values.** A script that reads it must strip the quotes, or a good token reads as refused (Next strips them itself).
- `next start` runs the server as a child process. A test that dies without stopping it leaves an orphaned `next-server` holding the test database (and, with its output pipe closed, it can spin at 100% CPU). The test scripts start it in its own process group and kill the group on every exit; if a run is cut short, check `lsof -nP -iTCP:3240-3247 -sTCP:LISTEN`.
