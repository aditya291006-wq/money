-- Bank email reader. Only the bank-mail edge function (service role) touches these tables.
create table public.mail_access (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table public.mail_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  token_enc text not null,
  since date not null,
  expired boolean not null default false,
  last_sync timestamptz,
  created_at timestamptz not null default now()
);
create table public.mail_seen (
  user_id uuid not null references auth.users(id) on delete cascade,
  msg_id text not null,
  result text not null check (result in ('added','matched','unread','ignored')),
  entry_id text,
  subject text,
  received_at timestamptz not null,
  primary key (user_id, msg_id)
);
alter table public.mail_access enable row level security;
alter table public.mail_links enable row level security;
alter table public.mail_seen enable row level security;
revoke all on public.mail_access, public.mail_links, public.mail_seen from anon, authenticated;
grant select, insert, update, delete on public.mail_access, public.mail_links, public.mail_seen to service_role;
