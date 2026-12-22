-- everyone reads from the 1st of the month in which they connected; the big-credit start is gone
update public.mail_links set since = date_trunc('month', created_at at time zone 'Asia/Kolkata')::date, last_sync = null;
delete from public.mail_seen where result = 'ignored';
alter table public.mail_links drop column since_at, drop column start_kind;
