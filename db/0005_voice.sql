-- The voice coach (16 Nov 2026): what each phone found when a voice session started, so a first try on the
-- iPhone reports itself (audio unlocked, screen kept awake, music ducked, first line played).
create table voice_report (
  id     text primary key default gen_random_uuid()::text,
  at     timestamptz not null default now(),
  device text not null,
  data   jsonb not null
);
create index voice_report_at on voice_report (at desc);
