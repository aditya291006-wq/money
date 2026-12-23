-- The currency an account's amounts are in. A label only: nothing is converted.
alter table public.user_settings add column if not exists currency text not null default 'INR' check (currency in ('INR', 'AED'));
