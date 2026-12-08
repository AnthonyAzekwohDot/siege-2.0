-- Home or gym (8 Dec 2026): where a day's workout was done, and the place last chosen. The week is the
-- same in both; the lifts differ (GYM_SCHEDULE in src/lib/constants.ts).
--
-- daily_logs.place defaults to 'home', which does two things at once. Every day logged before the switch
-- existed becomes a home day, said outright, so choosing the gym later never re-reads an old home day
-- (its review, its place in the coach's record) against the gym plan. And a row made by a deployment from
-- before this, which names no place when it inserts (the rollback target, or the old one still serving
-- while the new one goes out), is a home day too: that deployment only ever shows the home plan.
-- The deployment that knows the switch inserts null on purpose (getOrCreateDailyLog): a day not yet
-- chosen, shown in the profile's place, then home, until its first set is saved with the plan on screen.
alter table daily_logs add column place text default 'home' check (place in ('home', 'gym'));
alter table user_profiles add column training_place text check (training_place in ('home', 'gym'));
