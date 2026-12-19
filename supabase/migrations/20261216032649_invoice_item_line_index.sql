alter table public.invoice_items
  add column if not exists line_index integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.invoice_items'::regclass
      and conname='invoice_items_line_index_nonnegative'
  ) then
    alter table public.invoice_items
      add constraint invoice_items_line_index_nonnegative
      check (line_index is null or line_index >= 0);
  end if;
end $$;

create unique index if not exists invoice_items_invoice_line_index_uidx
  on public.invoice_items(invoice_id,line_index)
  where line_index is not null;