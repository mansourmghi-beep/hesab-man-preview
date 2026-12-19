
alter table public.stores drop constraint if exists stores_currency_code_check;
alter table public.stores alter column currency_code set default 'TOMAN';
alter table public.stores add constraint stores_currency_code_check check (currency_code = 'TOMAN');
update public.stores set currency_code = 'TOMAN' where currency_code <> 'TOMAN';

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
