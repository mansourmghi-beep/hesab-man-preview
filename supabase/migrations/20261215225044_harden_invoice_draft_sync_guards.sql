
create or replace function private.guard_invoice_item_mutation()
returns trigger language plpgsql set search_path=''
as $function$
declare v_old_status text; v_new_status text;
begin
 if tg_op in ('UPDATE','DELETE') then
  select i.status into v_old_status from public.invoices i
  where i.id=old.invoice_id and i.store_id=old.store_id;
  if v_old_status is distinct from 'draft' then
   raise exception 'posted_invoice_items_are_immutable';
  end if;
 end if;
 if tg_op in ('INSERT','UPDATE') then
  select i.status into v_new_status from public.invoices i
  where i.id=new.invoice_id and i.store_id=new.store_id;
  if v_new_status is distinct from 'draft' then
   raise exception 'posted_invoice_items_are_immutable';
  end if;
 end if;
 if tg_op='DELETE' then return old; else return new; end if;
end;
$function$;

do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.apply_invoice_draft_sync_core(uuid)'::regprocedure);
 oldf:=$oldf$       if (select status from public.invoices where id=v.entity_id and store_id=v.store_id)<>'draft' then
         raise exception 'only_draft_invoices_can_sync' using errcode='55000';
       end if;
       update public.invoices set invoice_kind=h.invoice_kind,$oldf$;
 newf:=$newf$       if (select status from public.invoices where id=v.entity_id and store_id=v.store_id)<>'draft' then
         raise exception 'only_draft_invoices_can_sync' using errcode='55000';
       end if;
       if (select invoice_kind from public.invoices where id=v.entity_id and store_id=v.store_id)<>h.invoice_kind
          or extract(year from (select issued_at from public.invoices where id=v.entity_id and store_id=v.store_id))
             <> extract(year from h.issued_at) then
         raise exception 'invoice_kind_and_numbering_year_immutable_after_creation' using errcode='22023';
       end if;
       update public.invoices set invoice_kind=h.invoice_kind,$newf$;
 if position(oldf in d)=0 then raise exception 'invoice update guard insertion point missing'; end if;
 execute replace(d,oldf,newf);

 d:=pg_get_functiondef('private.process_sync_inbox_batch_core(uuid,integer)'::regprocedure);
 oldf:=$oldf$if v_state in ('22023','23514','22003','22P02') then$oldf$;
 newf:=$newf$if v_state in ('22023','23514','22003','22P02','23502','23503','23505','55000') then$newf$;
 if position(oldf in d)=0 then raise exception 'batch rejection list missing'; end if;
 execute replace(d,oldf,newf);
end;
$migration$;
