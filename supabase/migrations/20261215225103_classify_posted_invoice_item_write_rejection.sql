
create or replace function private.guard_invoice_item_mutation()
returns trigger language plpgsql set search_path=''
as $function$
declare v_old_status text; v_new_status text;
begin
 if tg_op in ('UPDATE','DELETE') then
  select i.status into v_old_status from public.invoices i
  where i.id=old.invoice_id and i.store_id=old.store_id;
  if v_old_status is distinct from 'draft' then
   raise exception 'posted_invoice_items_are_immutable' using errcode='55000';
  end if;
 end if;
 if tg_op in ('INSERT','UPDATE') then
  select i.status into v_new_status from public.invoices i
  where i.id=new.invoice_id and i.store_id=new.store_id;
  if v_new_status is distinct from 'draft' then
   raise exception 'posted_invoice_items_are_immutable' using errcode='55000';
  end if;
 end if;
 if tg_op='DELETE' then return old; else return new; end if;
end;
$function$;
