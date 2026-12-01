-- Run this once in Supabase: SQL Editor > New query > paste > Run
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  uid text not null,
  text text not null,
  ts bigint not null
);
create index if not exists messages_ts_idx on public.messages (ts);

create table if not exists public.users (
  id text primary key,
  name text not null
);

-- Lock the tables: only the server (secret key) can read or write them.
alter table public.messages enable row level security;
alter table public.users enable row level security;
