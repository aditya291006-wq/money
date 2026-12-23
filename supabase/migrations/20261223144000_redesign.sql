-- cash taken out or paid in: changes the balance, but is neither spending nor money received
alter table public.entries drop constraint entries_type_check;
alter table public.entries add constraint entries_type_check check (type in ('received','personal','household','investment','cashout','cashin'));
-- memo: the person's own note beside the bank's name; ok: they have confirmed the guessed category
alter table public.entries add column memo text, add column ok boolean not null default false;
-- starting balance, spending limits, remembered shops, and since when new payments are put up for checking
alter table public.user_settings add column prefs jsonb not null default '{}'::jsonb;
