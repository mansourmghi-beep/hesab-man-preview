
alter table public.invoice_items
  add column if not exists revision bigint not null default 1;

create or replace function private.apply_invoice_draft_sync_core(p_inbox_id uuid)
returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
 v public.sync_inbox%rowtype;
 h public.invoices%rowtype;
 l public.invoice_items%rowtype;
 v_rev bigint;
 v_server jsonb;
 v_conflict uuid;
 v_year integer;
begin
 select * into v from public.sync_inbox where id=p_inbox_id for update;
 if not found or v.status<>'queued' then raise exception 'only queued sync items can be processed'; end if;
 if v.entity_table not in ('invoices','invoice_items') then raise exception 'invalid_invoice_sync_entity'; end if;
 if jsonb_typeof(v.payload)<>'object'
    or (v.payload->>'id')::uuid is distinct from v.entity_id
    or (v.payload->>'store_id')::uuid is distinct from v.store_id then
   raise exception 'invoice_payload_identity_mismatch' using errcode='22023';
 end if;

 if v.entity_table='invoices' then
   if v.payload - array['id','store_id','invoice_kind','external_number','original_invoice_id','supplier_id',
      'counterparty_name_snapshot','counterparty_phone_snapshot','issued_at','due_at',
      'subtotal_toman','discount_toman','total_toman','notes']::text[] <> '{}'::jsonb
      or not (v.payload ?& array['id','store_id','invoice_kind','issued_at','subtotal_toman','discount_toman','total_toman']) then
     raise exception 'invalid_invoice_draft_payload' using errcode='22023';
   end if;
   select * into h from jsonb_populate_record(null::public.invoices,v.payload);
   if h.invoice_kind not in ('sale','purchase','sale_return','purchase_return')
      or h.issued_at is null or h.subtotal_toman<0 or h.discount_toman<0
      or h.discount_toman>h.subtotal_toman or h.total_toman<0 then
     raise exception 'invalid_invoice_draft_fields' using errcode='22023';
   end if;
   select revision,to_jsonb(t) into v_rev,v_server from public.invoices t
   where id=v.entity_id and store_id=v.store_id and deleted_at is null for update;

   if v.operation='insert' then
     if v_rev is not null then
       v_conflict:=null;
     else
       v_year:=extract(year from h.issued_at)::integer;
       insert into public.invoices(id,store_id,invoice_kind,internal_number,external_number,
        original_invoice_id,supplier_id,counterparty_name_snapshot,counterparty_phone_snapshot,
        issued_at,due_at,subtotal_toman,discount_toman,total_toman,notes,status,revision,
        device_id,idempotency_key,created_by,created_at,updated_at)
       values(h.id,h.store_id,h.invoice_kind,
        public.allocate_invoice_number(h.store_id,h.invoice_kind,v_year),
        h.external_number,h.original_invoice_id,h.supplier_id,h.counterparty_name_snapshot,
        h.counterparty_phone_snapshot,h.issued_at,h.due_at,h.subtotal_toman,h.discount_toman,
        h.total_toman,h.notes,'draft',1,v.device_id,v.idempotency_key,v.actor_user_id,now(),now());
     end if;
   elsif v.operation='update' then
     if v_rev is null or v_rev<>v.base_revision then
       v_conflict:=null;
     else
       if (select status from public.invoices where id=v.entity_id and store_id=v.store_id)<>'draft' then
         raise exception 'only_draft_invoices_can_sync' using errcode='55000';
       end if;
       update public.invoices set invoice_kind=h.invoice_kind,external_number=h.external_number,
        original_invoice_id=h.original_invoice_id,supplier_id=h.supplier_id,
        counterparty_name_snapshot=h.counterparty_name_snapshot,
        counterparty_phone_snapshot=h.counterparty_phone_snapshot,issued_at=h.issued_at,
        due_at=h.due_at,subtotal_toman=h.subtotal_toman,discount_toman=h.discount_toman,
        total_toman=h.total_toman,notes=h.notes,revision=revision+1,device_id=v.device_id,updated_at=now()
       where id=v.entity_id and store_id=v.store_id and status='draft';
     end if;
   elsif v.operation='delete' then
     if v_rev is null or v_rev<>v.base_revision then
       v_conflict:=null;
     else
       if (select status from public.invoices where id=v.entity_id and store_id=v.store_id)<>'draft' then
         raise exception 'only_draft_invoices_can_sync' using errcode='55000';
       end if;
       update public.invoice_items set deleted_at=now(),revision=revision+1,updated_at=now()
       where invoice_id=v.entity_id and store_id=v.store_id and deleted_at is null;
       update public.invoices set deleted_at=now(),revision=revision+1,updated_at=now()
       where id=v.entity_id and store_id=v.store_id and status='draft';
     end if;
   else raise exception 'invalid_invoice_operation' using errcode='22023';
   end if;
 else
   if v.payload - array['id','store_id','invoice_id','product_id','product_name_snapshot','sku_snapshot',
       'quantity','unit_name_snapshot','unit_price_toman','unit_cost_toman',
       'line_discount_toman','line_total_toman']::text[] <> '{}'::jsonb
      or not (v.payload ?& array['id','store_id','invoice_id','product_name_snapshot','quantity',
       'unit_price_toman','line_total_toman']) then
     raise exception 'invalid_invoice_item_payload' using errcode='22023';
   end if;
   select * into l from jsonb_populate_record(null::public.invoice_items,v.payload);
   if l.product_name_snapshot is null or btrim(l.product_name_snapshot)=''
      or l.quantity<=0 or l.unit_price_toman<0 or l.line_discount_toman<0
      or l.line_total_toman<>round(l.quantity*l.unit_price_toman)::bigint-l.line_discount_toman then
     raise exception 'invalid_invoice_item_fields' using errcode='22023';
   end if;
   if not exists(select 1 from public.invoices i where i.id=l.invoice_id and i.store_id=v.store_id
      and i.status='draft' and i.deleted_at is null) then
     raise exception 'invoice_item_parent_must_be_active_draft' using errcode='55000';
   end if;
   select revision,to_jsonb(t) into v_rev,v_server from public.invoice_items t
   where id=v.entity_id and store_id=v.store_id and deleted_at is null for update;
   if v.operation='insert' then
     if v_rev is not null then v_conflict:=null;
     else
       insert into public.invoice_items(id,store_id,invoice_id,product_id,product_name_snapshot,
        sku_snapshot,quantity,unit_name_snapshot,unit_price_toman,unit_cost_toman,
        line_discount_toman,line_total_toman,revision,created_at,updated_at)
       values(l.id,l.store_id,l.invoice_id,l.product_id,l.product_name_snapshot,l.sku_snapshot,
        l.quantity,coalesce(l.unit_name_snapshot,'عدد'),l.unit_price_toman,l.unit_cost_toman,
        coalesce(l.line_discount_toman,0),l.line_total_toman,1,now(),now());
     end if;
   elsif v.operation='update' then
     if v_rev is null or v_rev<>v.base_revision then v_conflict:=null;
     else
       update public.invoice_items set invoice_id=l.invoice_id,product_id=l.product_id,
        product_name_snapshot=l.product_name_snapshot,sku_snapshot=l.sku_snapshot,
        quantity=l.quantity,unit_name_snapshot=coalesce(l.unit_name_snapshot,'عدد'),
        unit_price_toman=l.unit_price_toman,unit_cost_toman=l.unit_cost_toman,
        line_discount_toman=coalesce(l.line_discount_toman,0),line_total_toman=l.line_total_toman,
        revision=revision+1,updated_at=now()
       where id=v.entity_id and store_id=v.store_id and deleted_at is null;
     end if;
   elsif v.operation='delete' then
     if v_rev is null or v_rev<>v.base_revision then v_conflict:=null;
     else
       update public.invoice_items set deleted_at=now(),revision=revision+1,updated_at=now()
       where id=v.entity_id and store_id=v.store_id and deleted_at is null;
     end if;
   else raise exception 'invalid_invoice_item_operation' using errcode='22023';
   end if;
 end if;

 if (v.operation='insert' and v_rev is not null)
   or (v.operation in ('update','delete') and (v_rev is null or v_rev<>v.base_revision)) then
   insert into public.sync_conflicts(store_id,inbox_id,entity_table,entity_id,base_revision,
     server_revision,client_payload,server_payload)
   values(v.store_id,v.id,v.entity_table,v.entity_id,v.base_revision,v_rev,v.payload,v_server)
   returning id into v_conflict;
   update public.sync_inbox set status='conflict',processed_at=now(),
    result=jsonb_build_object('reason','invoice_draft_revision_conflict','conflict_id',v_conflict)
   where id=v.id;
   return jsonb_build_object('status','conflict','conflict_id',v_conflict);
 end if;

 update public.sync_inbox set status='applied',processed_at=now(),
  result=jsonb_build_object('status','applied','entity_table',v.entity_table,'entity_id',v.entity_id)
 where id=v.id;
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data)
 values(v.store_id,v.actor_user_id,v.device_id,'sync_apply_draft_'||v.operation,v.entity_table,v.entity_id,v.payload);
 return jsonb_build_object('status','applied','entity_table',v.entity_table,'entity_id',v.entity_id);
end;
$function$;

revoke all on function private.apply_invoice_draft_sync_core(uuid) from public,anon,authenticated;

do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.receive_sync_batch_core(uuid,uuid,jsonb)'::regprocedure);
 oldf:=$oldf$('products','suppliers','staff','store_expenses','invoices','stock_commands')$oldf$;
 newf:=$newf$('products','suppliers','staff','store_expenses','invoices','invoice_items','stock_commands')$newf$;
 if position(oldf in d)=0 then raise exception 'receive allowlist fragment missing'; end if;
 execute replace(d,oldf,newf);

 d:=pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure);
 oldf:=$oldf$  v_stock_status text;
begin$oldf$;
 newf:=$newf$  v_stock_status text;
  v_invoice_result jsonb;
begin$newf$;
 if position(oldf in d)=0 then raise exception 'processor declaration fragment missing'; end if;
 d:=replace(d,oldf,newf);
 oldf:=$oldf$  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$oldf$;
 newf:=$newf$  if v_inbox.entity_table in ('invoices','invoice_items') then
    v_invoice_result:=private.apply_invoice_draft_sync_core(v_inbox.id);
    return v_invoice_result;
  end if;
  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$newf$;
 if position(oldf in d)=0 then raise exception 'processor branch fragment missing'; end if;
 d:=replace(d,oldf,newf);
 execute d;
end;
$migration$;
