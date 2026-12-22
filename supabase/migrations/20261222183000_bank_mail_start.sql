-- where reading starts: after the last statement, at the latest big credit (since_at is its exact time), or this month
alter table public.mail_links
  add column since_at timestamptz,
  add column start_kind text not null default 'statement' check (start_kind in ('statement','salary','month'));
