-- the bank-mail edge function reads entries (to avoid doubles) and adds new ones; it never edits or deletes them
grant select, insert on public.entries to service_role;
