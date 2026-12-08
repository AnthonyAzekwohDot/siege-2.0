-- The coach's review of each training day (src/server/coach/review.ts): one row per day. `basis` is a
-- fingerprint of every fact it judged except the times between ticks, so the same session is never
-- reviewed, or paid for, twice; `generations` counts attempts, capped per day; `pending_*` marks the one review being written
-- for the day, and only the attempt holding `pending_token` may store its review or clear the mark.
create table session_review (
  day text primary key,
  basis text,
  review jsonb,
  cost_micros bigint not null default 0,
  generations int not null default 0,
  pending_until timestamptz,
  pending_basis text,
  pending_token text,
  written_at timestamptz,
  updated_at timestamptz not null default now()
);
