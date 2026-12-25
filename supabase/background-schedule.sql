-- Starts background reading: every 5 minutes, call the bank-mail function. Not a migration on purpose:
-- run it by hand, last, once the function that knows the "background" action is live.
-- To stop: select cron.unschedule('bank-mail-background');
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('bank-mail-background', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://jccxvetqdjdkjgyqtert.supabase.co/functions/v1/bank-mail',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select cron_key from public.push_config)),
    body := '{"action":"background"}'::jsonb,
    timeout_milliseconds := 60000)
$$);
