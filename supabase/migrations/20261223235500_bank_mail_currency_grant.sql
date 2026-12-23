-- bank-mail runs as service_role and must know each account's currency.
grant select (user_id, currency) on public.user_settings to service_role;
