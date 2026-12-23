-- Masked wording of bank alerts the app could not read, kept only for people who agree in the app. Nothing is written while SHARE_ON is false.
alter table public.mail_links add column if not exists share boolean not null default false;
create table if not exists public.mail_samples (
  user_id uuid not null references auth.users(id) on delete cascade,
  msg_id text not null,
  domain text not null,
  wording text not null check (length(wording) <= 1300),
  created_at timestamptz not null default now(),
  primary key (user_id, msg_id)
);
alter table public.mail_samples enable row level security;
revoke all on public.mail_samples from anon, authenticated;
grant select, insert, update, delete on public.mail_samples to service_role;
