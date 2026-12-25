-- Phone notifications and background reading. Only the bank-mail edge function (service role) touches these tables.
create table public.push_config (
  id int primary key default 1 check (id = 1),
  public_key text,
  private_enc text,                                   -- encrypted by the function, like the Gmail tokens
  everyone boolean not null default false,            -- false: only the testers below get background reading and notifications
  testers uuid[] not null default '{}',
  cron_key text not null default gen_random_uuid()::text || gen_random_uuid()::text
);
insert into public.push_config default values;
create table public.push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  prefs jsonb not null default '{}'::jsonb,
  held text[] not null default '{}',                  -- what came in during quiet hours, sent together in the morning
  last_eve date,
  last_sun date,
  created_at timestamptz not null default now()
);
create index push_subs_user on public.push_subs (user_id);
alter table public.push_config enable row level security;
alter table public.push_subs enable row level security;
revoke all on public.push_config, public.push_subs from anon, authenticated;
grant select, update on public.push_config to service_role;
grant select, insert, update, delete on public.push_subs to service_role;
-- the wording needs the starting balance, limits, remembered shops and category names
grant select (user_id, currency, prefs, categories) on public.user_settings to service_role;
-- a tap on Personal or Household on an Android notification
grant update (type, cat, ok, updated_at) on public.entries to service_role;
