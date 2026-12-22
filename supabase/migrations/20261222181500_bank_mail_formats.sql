-- Alert formats learned with AI, shared by everyone at the same bank. Each row is one AI attempt (also used for the daily limit).
create table public.mail_formats (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  domain text not null,
  ok boolean not null,
  dir text check (dir in ('in','out')),
  pattern text,
  note text,
  created_at timestamptz not null default now(),
  check (not ok or (dir is not null and pattern is not null))
);
create index mail_formats_domain on public.mail_formats (domain) where ok;
alter table public.mail_formats enable row level security;
revoke all on public.mail_formats from anon, authenticated;
grant select, insert on public.mail_formats to service_role;
alter table public.mail_seen add column domain text, add column tries int not null default 0;
