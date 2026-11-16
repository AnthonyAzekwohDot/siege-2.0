-- Siege on Neon (16 Nov 2026). The browser can no longer reach the database; the server is the only door,
-- so it now checks who is knocking. One owner, several devices: each device signs in once with a short
-- code from a device already signed in (or a setup link made on the owner's computer), then holds a
-- session cookie. And the coach: conversations with Claude, and what each answer cost.

create table device_session (
  id           text primary key default gen_random_uuid()::text,
  token_hash   text not null unique,
  label        text not null default 'This device' check (length(label) between 1 and 80),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz
);

-- A code is shown once, kept only as a hash, works once, for minutes.
create table pairing_code (
  id         text primary key default gen_random_uuid()::text,
  code_hash  text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);

-- Wrong codes, so guessing is slowed to nothing. Kept a day.
create table auth_failure (
  id      bigint generated always as identity primary key,
  ip_hash text not null,
  at      timestamptz not null default now()
);
create index auth_failure_recent on auth_failure (at);

create table coach_thread (
  id          text primary key default gen_random_uuid()::text,
  title       text not null check (length(title) <= 120),
  system      jsonb not null,
  record_hash text,
  busy_until  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table coach_message (
  id         bigint generated always as identity primary key,
  thread_id  text not null references coach_thread(id) on delete cascade,
  seq        integer not null,
  role       text not null check (role in ('user', 'assistant', 'system')),
  content    jsonb not null,
  note       text,
  created_at timestamptz not null default now(),
  unique (thread_id, seq)
);

-- Every call reserves its worst case first and settles to what it really cost, so the monthly limit holds.
create table coach_usage (
  id                 text primary key default gen_random_uuid()::text,
  model              text not null,
  input_tokens       integer not null default 0,
  output_tokens      integer not null default 0,
  cache_read_tokens  integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_micros        bigint not null,
  ok                 boolean,
  error              text,
  note               text,
  created_at         timestamptz not null default now()
);
create index coach_usage_month on coach_usage (created_at);

alter table user_profiles add column if not exists coach_enabled boolean not null default true;
alter table user_profiles add column if not exists coach_cap_cents integer not null default 1000 check (coach_cap_cents between 0 and 100000);
