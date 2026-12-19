ALTER TABLE public.invoice_items ADD COLUMN IF NOT EXISTS cost_amount_toman bigint;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS cost_amount_toman bigint;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_items_cost_amount_nonnegative') THEN
  ALTER TABLE public.invoice_items ADD CONSTRAINT invoice_items_cost_amount_nonnegative CHECK (cost_amount_toman IS NULL OR cost_amount_toman>=0) NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='stock_movements_cost_amount_nonnegative') THEN
  ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_cost_amount_nonnegative CHECK (cost_amount_toman IS NULL OR cost_amount_toman>=0) NOT VALID;
 END IF;
END $$;
ALTER TABLE public.invoice_items VALIDATE CONSTRAINT invoice_items_cost_amount_nonnegative;
ALTER TABLE public.stock_movements VALIDATE CONSTRAINT stock_movements_cost_amount_nonnegative;
COMMENT ON COLUMN public.invoice_items.cost_amount_toman IS 'Exact total inventory cost snapshot for this invoice line, in integer Toman.';
COMMENT ON COLUMN public.stock_movements.cost_amount_toman IS 'Exact total inventory value moved by this row, positive magnitude in integer Toman.';
CREATE OR REPLACE FUNCTION private.apply_invoice_draft_sync_core(p_inbox_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
       if (select invoice_kind from public.invoices where id=v.entity_id and store_id=v.store_id)<>h.invoice_kind
          or extract(year from (select issued_at from public.invoices where id=v.entity_id and store_id=v.store_id))
             <> extract(year from h.issued_at) then
         raise exception 'invoice_kind_and_numbering_year_immutable_after_creation' using errcode='22023';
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
       'quantity','unit_name_snapshot','unit_price_toman','unit_cost_toman','cost_amount_toman',
       'line_discount_toman','line_total_toman']::text[] <> '{}'::jsonb
      or not (v.payload ?& array['id','store_id','invoice_id','product_name_snapshot','quantity',
       'unit_price_toman','line_total_toman']) then
     raise exception 'invalid_invoice_item_payload' using errcode='22023';
   end if;
   select * into l from jsonb_populate_record(null::public.invoice_items,v.payload);
   if l.product_name_snapshot is null or btrim(l.product_name_snapshot)=''
      or l.quantity<=0 or l.unit_price_toman<0 or l.line_discount_toman<0
      or (l.cost_amount_toman is not null and l.cost_amount_toman<0)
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
        sku_snapshot,quantity,unit_name_snapshot,unit_price_toman,unit_cost_toman,cost_amount_toman,
        line_discount_toman,line_total_toman,revision,created_at,updated_at)
       values(l.id,l.store_id,l.invoice_id,l.product_id,l.product_name_snapshot,l.sku_snapshot,
        l.quantity,coalesce(l.unit_name_snapshot,'عدد'),l.unit_price_toman,l.unit_cost_toman,l.cost_amount_toman,
        coalesce(l.line_discount_toman,0),l.line_total_toman,1,now(),now());
     end if;
   elsif v.operation='update' then
     if v_rev is null or v_rev<>v.base_revision then v_conflict:=null;
     else
       update public.invoice_items set invoice_id=l.invoice_id,product_id=l.product_id,
        product_name_snapshot=l.product_name_snapshot,sku_snapshot=l.sku_snapshot,
        quantity=l.quantity,unit_name_snapshot=coalesce(l.unit_name_snapshot,'عدد'),
        unit_price_toman=l.unit_price_toman,unit_cost_toman=l.unit_cost_toman,
        cost_amount_toman=l.cost_amount_toman,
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

CREATE OR REPLACE FUNCTION private.post_invoice_core(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_invoice public.invoices%rowtype;
  v_subtotal bigint;
  v_line_discount bigint;
  v_total bigint;
  v_item record;
  v_delta numeric(18,3);
  v_count integer := 0;
  v_original_kind text;
begin
  select * into v_invoice
  from public.invoices
  where id=p_invoice_id and deleted_at is null
  for update;

  if not found then raise exception 'invoice_not_found'; end if;
  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status <> 'draft' then raise exception 'invoice_not_draft'; end if;

  select coalesce(sum(round(quantity*unit_price_toman)::bigint),0),
         coalesce(sum(line_discount_toman),0),
         coalesce(sum(line_total_toman),0),
         count(*)::int
  into v_subtotal,v_line_discount,v_total,v_count
  from public.invoice_items
  where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null;

  if v_count=0 then raise exception 'invoice_has_no_items'; end if;
  if exists (
    select 1 from public.invoice_items
    where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null
      and line_total_toman <> round(quantity*unit_price_toman)::bigint-line_discount_toman
  ) then raise exception 'invoice_line_total_mismatch'; end if;

  if v_invoice.subtotal_toman <> v_subtotal then raise exception 'invoice_subtotal_mismatch'; end if;
  if v_invoice.discount_toman > v_subtotal-v_line_discount then raise exception 'discount_exceeds_net_subtotal'; end if;
  if v_invoice.total_toman <> v_total-v_invoice.discount_toman then
    raise exception 'invoice_total_mismatch';
  end if;

  if v_invoice.invoice_kind in ('sale_return','purchase_return') then
    select invoice_kind into v_original_kind
    from public.invoices
    where id=v_invoice.original_invoice_id
      and store_id=v_invoice.store_id
      and status in ('posted','partially_paid','settled')
      and deleted_at is null
    for update;
    if not found then raise exception 'original_invoice_not_found_or_unposted'; end if;
    if (v_invoice.invoice_kind='sale_return' and v_original_kind<>'sale')
       or (v_invoice.invoice_kind='purchase_return' and v_original_kind<>'purchase') then
      raise exception 'original_invoice_kind_mismatch';
    end if;
    if exists (
      select 1
      from (
        select product_id, sum(quantity) qty
        from public.invoice_items
        where invoice_id=p_invoice_id and store_id=v_invoice.store_id and deleted_at is null
        group by product_id
      ) r
      left join (
        select oi.product_id,
               sum(oi.quantity) original_qty,
               coalesce((
                 select sum(ri.quantity)
                 from public.invoices ret
                 join public.invoice_items ri on ri.invoice_id=ret.id and ri.store_id=ret.store_id
                 where ret.store_id=v_invoice.store_id
                   and ret.original_invoice_id=v_invoice.original_invoice_id
                   and ret.invoice_kind=v_invoice.invoice_kind
                   and ret.status in ('posted','partially_paid','settled')
                   and ret.deleted_at is null
                   and ri.product_id=oi.product_id and ri.deleted_at is null
               ),0) returned_qty
        from public.invoice_items oi
        where oi.invoice_id=v_invoice.original_invoice_id
          and oi.store_id=v_invoice.store_id and oi.deleted_at is null
        group by oi.product_id
      ) o on o.product_id=r.product_id
      where o.product_id is null or o.returned_qty+r.qty>o.original_qty
    ) then raise exception 'return_quantity_exceeds_original';
    end if;

    -- Returned value, before this return invoice's header discount, may not
    -- exceed the original product value after its allocated invoice discount.
    if exists (
      with original_invoice as (
        select discount_toman
        from public.invoices
        where id=v_invoice.original_invoice_id
          and store_id=v_invoice.store_id
          and deleted_at is null
      ),
      original_by_product as (
        select product_id,sum(line_total_toman)::numeric as product_gross
        from public.invoice_items
        where invoice_id=v_invoice.original_invoice_id
          and store_id=v_invoice.store_id and deleted_at is null
        group by product_id
      ),
      original_total as (
        select coalesce(sum(product_gross),0)::numeric as gross
        from original_by_product
      ),
      current_return_invoice_product as (
        select product_id,sum(line_total_toman)::numeric as product_gross
        from public.invoice_items
        where invoice_id=p_invoice_id and store_id=v_invoice.store_id and deleted_at is null
        group by product_id
      ),
      current_return_total as (
        select coalesce(sum(product_gross),0)::numeric as gross from current_return_invoice_product
      ),
      current_return as (
        select cr.product_id,
          cr.product_gross -
          (v_invoice.discount_toman::numeric * cr.product_gross / nullif(ct.gross,0)) as returned_net
        from current_return_invoice_product cr cross join current_return_total ct
      ),
      prior_return_invoice_product as (
        select ret.id as return_id,ret.discount_toman,ri.product_id,
          sum(ri.line_total_toman)::numeric as product_gross
        from public.invoices ret
        join public.invoice_items ri on ri.invoice_id=ret.id and ri.store_id=ret.store_id
        where ret.store_id=v_invoice.store_id
          and ret.original_invoice_id=v_invoice.original_invoice_id
          and ret.invoice_kind=v_invoice.invoice_kind
          and ret.status in ('posted','partially_paid','settled')
          and ret.deleted_at is null and ri.deleted_at is null
        group by ret.id,ret.discount_toman,ri.product_id
      ),
      prior_return_invoice_total as (
        select return_id,sum(product_gross)::numeric as gross
        from prior_return_invoice_product group by return_id
      ),
      prior_returns as (
        select pr.product_id,sum(
          pr.product_gross -
          (pr.discount_toman::numeric * pr.product_gross / nullif(pt.gross,0))
        )::numeric as returned_net
        from prior_return_invoice_product pr
        join prior_return_invoice_total pt on pt.return_id=pr.return_id
        group by pr.product_id
      )
      select 1
      from current_return cr
      join original_by_product obp on obp.product_id=cr.product_id
      cross join original_invoice oi
      cross join original_total ot
      left join prior_returns pr on pr.product_id=cr.product_id
      where ot.gross<=0
         or coalesce(pr.returned_net,0)+cr.returned_net >
            obp.product_gross -
            (oi.discount_toman::numeric * obp.product_gross / nullif(ot.gross,0))
    ) then raise exception 'return_value_exceeds_original_product_value';
    end if;
  end if;

  -- Lock all affected products in a stable order before checking stock.
  for v_item in
    select p.id
    from public.products p
    join (
      select product_id
      from public.invoice_items
      where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null
      group by product_id
    ) i on i.product_id=p.id
    where p.store_id=v_invoice.store_id
    order by p.id
    for update of p
  loop
    null;
  end loop;

  for v_item in
    select ii.product_id, sum(
      case
        when v_invoice.invoice_kind in ('purchase','sale_return') then ii.quantity
        when v_invoice.invoice_kind in ('sale','purchase_return') then -ii.quantity
      end
    ) as delta, min(ii.product_name_snapshot) as product_name
    from public.invoice_items ii
    where ii.store_id=v_invoice.store_id and ii.invoice_id=p_invoice_id and ii.deleted_at is null
    group by ii.product_id
    order by ii.product_id
  loop
    if v_item.product_id is null then raise exception 'invoice_item_missing_product'; end if;
    if coalesce((
      select sum(sm.quantity_delta)
      from public.stock_movements sm
      where sm.store_id=v_invoice.store_id and sm.product_id=v_item.product_id
        and sm.deleted_at is null
    ),0)+v_item.delta < 0 then
      raise exception 'insufficient_stock_for_product %',v_item.product_name;
    end if;
  end loop;

  for v_item in
    select product_id,quantity,unit_cost_toman,cost_amount_toman,product_name_snapshot
    from public.invoice_items
    where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null
    order by id
  loop
    v_delta := case
      when v_invoice.invoice_kind in ('purchase','sale_return') then v_item.quantity
      when v_invoice.invoice_kind in ('sale','purchase_return') then -v_item.quantity
    end;
    insert into public.stock_movements(
      store_id,product_id,movement_type,quantity_delta,unit_cost_toman,cost_amount_toman,
      source_type,source_id,occurred_at,created_by
    ) values (
      v_invoice.store_id,v_item.product_id,v_invoice.invoice_kind,v_delta,
      v_item.unit_cost_toman,
      coalesce(v_item.cost_amount_toman,
        case when v_item.unit_cost_toman is null then null
             else round(v_item.quantity*v_item.unit_cost_toman)::bigint end),
      'invoice',p_invoice_id,v_invoice.issued_at,(select auth.uid())
    );
  end loop;

  update public.invoices
  set status='posted',updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,after_data)
  values(v_invoice.store_id,(select auth.uid()),'post','invoices',p_invoice_id,
    jsonb_build_object('invoice_kind',v_invoice.invoice_kind,'total_toman',v_invoice.total_toman));

  return jsonb_build_object('invoice_id',p_invoice_id,'status','posted','stock_movements',v_count);
end;
$function$;

CREATE OR REPLACE FUNCTION private.set_opening_stock_core(p_store_id uuid, p_product_id uuid, p_quantity numeric, p_unit_cost_toman bigint, p_device_id uuid, p_idempotency_key uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_user_id uuid:=auth.uid(); v_existing public.stock_movements%rowtype;
 v_product public.products%rowtype; v_movement_id uuid;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'not_authorized'; end if;
 if p_quantity is null or p_quantity<=0 or p_quantity>999999999999 or round(p_quantity,3)<>p_quantity then raise exception 'invalid_opening_quantity'; end if;
 if p_unit_cost_toman is null or p_unit_cost_toman<0 then raise exception 'valid_opening_unit_cost_required'; end if;
 if p_idempotency_key is null then raise exception 'idempotency_key_required'; end if;
 if p_notes is not null and length(p_notes)>1000 then raise exception 'notes_too_long'; end if;
 if p_device_id is not null and not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null) then raise exception 'device_not_authorized'; end if;

 select * into v_product from public.products where id=p_product_id and store_id=p_store_id and deleted_at is null for update;
 if not found then raise exception 'product_not_found'; end if;

 select * into v_existing from public.stock_movements where store_id=p_store_id and idempotency_key=p_idempotency_key;
 if found then
  if v_existing.product_id<>p_product_id or v_existing.movement_type<>'opening' or v_existing.quantity_delta<>p_quantity or v_existing.unit_cost_toman<>p_unit_cost_toman then raise exception 'idempotency_key_payload_mismatch'; end if;
  return jsonb_build_object('movement_id',v_existing.id,'status','already_recorded');
 end if;
 if exists(select 1 from public.stock_movements where store_id=p_store_id and product_id=p_product_id) then raise exception 'opening_stock_already_recorded'; end if;

 insert into public.stock_movements(store_id,product_id,movement_type,quantity_delta,unit_cost_toman,cost_amount_toman,source_type,occurred_at,device_id,idempotency_key,notes,created_by)
 values(p_store_id,p_product_id,'opening',p_quantity,p_unit_cost_toman,round(p_quantity*p_unit_cost_toman)::bigint,'manual_opening',now(),p_device_id,p_idempotency_key,nullif(btrim(p_notes),''),v_user_id)
 returning id into v_movement_id;
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,after_data)
 values(p_store_id,v_user_id,p_device_id,'opening_stock_recorded','stock_movements',v_movement_id,
 jsonb_build_object('product_id',p_product_id,'quantity',p_quantity,'unit_cost_toman',p_unit_cost_toman,'notes',nullif(btrim(p_notes),'')));
 return jsonb_build_object('movement_id',v_movement_id,'status','recorded');
end;
$function$;

CREATE OR REPLACE FUNCTION private.adjust_stock_core(p_store_id uuid, p_product_id uuid, p_direction text, p_quantity numeric, p_unit_cost_toman bigint, p_device_id uuid, p_idempotency_key uuid, p_notes text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_user_id uuid:=auth.uid(); v_existing public.stock_movements%rowtype;
 v_product public.products%rowtype; v_current_qty numeric; v_current_value numeric;
 v_missing_cost_count bigint; v_cost bigint; v_cost_amount bigint; v_delta numeric; v_type text; v_movement_id uuid;
begin
 if v_user_id is null then raise exception 'authentication_required'; end if;
 if not private.has_store_role(p_store_id,array['owner','admin','manager']::text[]) then raise exception 'not_authorized'; end if;
 if p_direction is null or p_direction not in ('in','out') then raise exception 'invalid_adjustment_direction'; end if;
 if p_quantity is null or p_quantity<=0 or p_quantity>999999999999 or round(p_quantity,3)<>p_quantity then raise exception 'invalid_adjustment_quantity'; end if;
 if p_idempotency_key is null then raise exception 'idempotency_key_required'; end if;
 if p_notes is null or length(btrim(p_notes))=0 or length(p_notes)>1000 then raise exception 'adjustment_reason_required'; end if;
 if p_direction='in' and (p_unit_cost_toman is null or p_unit_cost_toman<0) then raise exception 'valid_adjustment_in_unit_cost_required'; end if;
 if p_direction='out' and p_unit_cost_toman is not null then raise exception 'out_adjustment_cost_is_calculated'; end if;
 if p_device_id is not null and not exists(select 1 from public.devices d where d.id=p_device_id and d.store_id=p_store_id and d.user_id=v_user_id and d.deleted_at is null) then raise exception 'device_not_authorized'; end if;

 select * into v_product from public.products where id=p_product_id and store_id=p_store_id and deleted_at is null for update;
 if not found then raise exception 'product_not_found'; end if;

 select * into v_existing from public.stock_movements where store_id=p_store_id and idempotency_key=p_idempotency_key;
 if found then
  if v_existing.product_id<>p_product_id or v_existing.movement_type<>(case when p_direction='in' then 'adjustment_in' else 'adjustment_out' end) or abs(v_existing.quantity_delta)<>p_quantity
    or v_existing.unit_cost_toman is distinct from (case when p_direction='out' then v_existing.unit_cost_toman else p_unit_cost_toman end)
    or v_existing.notes is distinct from btrim(p_notes)
   then raise exception 'idempotency_key_payload_mismatch'; end if;
  return jsonb_build_object('movement_id',v_existing.id,'status','already_recorded');
 end if;

 select coalesce(sum(sm.quantity_delta),0),
 coalesce(sum(case when sm.cost_amount_toman is not null
   then sign(sm.quantity_delta)*sm.cost_amount_toman
   else sm.quantity_delta*sm.unit_cost_toman end),0),
 count(*) filter(where sm.cost_amount_toman is null and sm.unit_cost_toman is null)
 into v_current_qty,v_current_value,v_missing_cost_count
 from public.stock_movements sm where sm.store_id=p_store_id and sm.product_id=p_product_id and sm.deleted_at is null;

 if p_direction='in' then
  v_cost:=p_unit_cost_toman; v_cost_amount:=round(p_quantity*p_unit_cost_toman)::bigint;
  v_delta:=p_quantity; v_type:='adjustment_in';
 else
  if v_current_qty<=0 then raise exception 'no_positive_stock_to_adjust_out'; end if;
  if p_quantity>v_current_qty then raise exception 'adjustment_exceeds_available_stock'; end if;
  if v_missing_cost_count>0 then raise exception 'cannot_value_stock_with_missing_cost_history'; end if;
  if v_current_value<0 then raise exception 'invalid_negative_inventory_value'; end if;
  v_cost_amount:=round(p_quantity*v_current_value/v_current_qty)::bigint;
  v_cost:=round(v_cost_amount/p_quantity)::bigint; v_delta:=-p_quantity; v_type:='adjustment_out';
 end if;

 insert into public.stock_movements(store_id,product_id,movement_type,quantity_delta,unit_cost_toman,cost_amount_toman,source_type,occurred_at,device_id,idempotency_key,notes,created_by)
 values(p_store_id,p_product_id,v_type,v_delta,v_cost,v_cost_amount,'manual_adjustment',now(),p_device_id,p_idempotency_key,btrim(p_notes),v_user_id)
 returning id into v_movement_id;
 insert into public.audit_logs(store_id,actor_user_id,device_id,action,entity_table,entity_id,before_data,after_data)
 values(p_store_id,v_user_id,p_device_id,'stock_adjustment_recorded','stock_movements',v_movement_id,
 jsonb_build_object('stock_quantity_before',v_current_qty,'inventory_value_before_toman',v_current_value),
 jsonb_build_object('product_id',p_product_id,'direction',p_direction,'quantity',p_quantity,'unit_cost_toman',v_cost,'stock_quantity_after',v_current_qty+v_delta,'notes',btrim(p_notes)));
 return jsonb_build_object('movement_id',v_movement_id,'status','recorded','quantity_delta',v_delta,'unit_cost_toman',v_cost);
end;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_unpaid_posted_invoice_core(p_invoice_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_invoice public.invoices%rowtype;
  v_movement record;
  v_stock numeric(18,3);
  v_count integer := 0;
begin
  select * into v_invoice from public.invoices
  where id=p_invoice_id and deleted_at is null
  for update;
  if not found then raise exception 'invoice_not_found'; end if;

  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status not in ('posted','partially_paid','settled') then
    raise exception 'invoice_not_in_cancellable_state';
  end if;
  if exists (
    select 1
    from public.payment_allocations pa
    join public.payments p
      on p.id=pa.payment_id and p.store_id=pa.store_id and p.deleted_at is null
    where pa.store_id=v_invoice.store_id and pa.invoice_id=p_invoice_id
      and not exists (
        select 1 from public.payments rv
        where rv.store_id=p.store_id and rv.reversal_of_payment_id=p.id
          and rv.deleted_at is null
      )
  ) then
    raise exception 'invoice_has_unreversed_payments_use_payment_reversal_first';
  end if;
  if exists (
    select 1 from public.invoices
    where store_id=v_invoice.store_id and original_invoice_id=p_invoice_id
      and invoice_kind in ('sale_return','purchase_return')
      and status in ('posted','partially_paid','settled') and deleted_at is null
  ) then
    raise exception 'invoice_has_returns_cannot_cancel';
  end if;
  if exists (
    select 1 from public.stock_movements
    where store_id=v_invoice.store_id and source_type='invoice_reversal'
      and source_id=p_invoice_id
  ) then
    raise exception 'invoice_already_reversed';
  end if;

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           case when abs(sum(sm.quantity_delta))>0 then
             round(sum(coalesce(sm.cost_amount_toman,
               case when sm.unit_cost_toman is null then null
                    else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end))
               / abs(sum(sm.quantity_delta)))::bigint
             else min(sm.unit_cost_toman) end as unit_cost,
           sum(coalesce(sm.cost_amount_toman,
             case when sm.unit_cost_toman is null then null
                  else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end)) as original_cost_amount
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    select coalesce(sum(quantity_delta),0)
      into v_stock
    from public.stock_movements
    where store_id=v_invoice.store_id and product_id=v_movement.product_id
      and deleted_at is null;
    if v_stock - v_movement.original_delta < 0 then
      raise exception 'cancellation_would_make_negative_stock_for_product %',v_movement.product_id;
    end if;
  end loop;

  for v_movement in
    select sm.product_id, sum(sm.quantity_delta) as original_delta,
           case when abs(sum(sm.quantity_delta))>0 then
             round(sum(coalesce(sm.cost_amount_toman,
               case when sm.unit_cost_toman is null then null
                    else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end))
               / abs(sum(sm.quantity_delta)))::bigint
             else min(sm.unit_cost_toman) end as unit_cost,
           sum(coalesce(sm.cost_amount_toman,
             case when sm.unit_cost_toman is null then null
                  else round(abs(sm.quantity_delta)*sm.unit_cost_toman)::bigint end)) as original_cost_amount
    from public.stock_movements sm
    where sm.store_id=v_invoice.store_id
      and sm.source_type='invoice' and sm.source_id=p_invoice_id
      and sm.deleted_at is null
    group by sm.product_id
    order by sm.product_id
  loop
    if v_movement.original_delta <> 0 then
      insert into public.stock_movements(
        store_id,product_id,movement_type,quantity_delta,unit_cost_toman,cost_amount_toman,
        source_type,source_id,occurred_at,created_by,notes
      ) values (
        v_invoice.store_id,v_movement.product_id,'reversal',
        -v_movement.original_delta,v_movement.unit_cost,v_movement.original_cost_amount,
        'invoice_reversal',p_invoice_id,now(),(select auth.uid()),
        coalesce(nullif(p_reason,''),'لغو فاکتور ثبت‌شده')
      );
      v_count := v_count+1;
    end if;
  end loop;

  perform set_config('app.allow_invoice_cancel','on',true);
  update public.invoices
  set status='cancelled',updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,before_data,after_data)
  values(v_invoice.store_id,(select auth.uid()),'cancel_with_stock_reversal','invoices',p_invoice_id,
    jsonb_build_object('status',v_invoice.status),
    jsonb_build_object('status','cancelled','reason',p_reason,'reversal_movements',v_count));

  return jsonb_build_object('invoice_id',p_invoice_id,'status','cancelled','reversal_movements',v_count);
end;
$function$;

CREATE OR REPLACE FUNCTION private.create_invoice_correction_draft_core(p_cancelled_invoice_id uuid, p_device_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_source public.invoices%rowtype;
  v_new_id uuid := gen_random_uuid();
  v_new_number text;
  v_new_year integer;
  v_item_count integer := 0;
begin
  select * into v_source
  from public.invoices
  where id=p_cancelled_invoice_id and deleted_at is null
  for update;

  if not found then raise exception 'invoice_not_found'; end if;

  if not private.has_store_role(v_source.store_id,array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;

  if v_source.status <> 'cancelled' then
    raise exception 'correction_source_must_be_cancelled';
  end if;

  if p_device_id is not null and not exists (
    select 1 from public.devices d
    where d.id=p_device_id and d.store_id=v_source.store_id
      and d.user_id=(select auth.uid()) and d.deleted_at is null
  ) then
    raise exception 'device_not_owned_by_current_user';
  end if;

  if exists (
    select 1 from public.invoices c
    where c.store_id=v_source.store_id
      and c.corrects_invoice_id=p_cancelled_invoice_id
      and c.status <> 'cancelled'
      and c.deleted_at is null
  ) then
    raise exception 'active_correction_already_exists';
  end if;

  if not exists (
    select 1 from public.invoice_items ii
    where ii.store_id=v_source.store_id
      and ii.invoice_id=v_source.id and ii.deleted_at is null
  ) then
    raise exception 'source_invoice_has_no_items';
  end if;

  -- The replacement is dated now so it receives a fresh number in the current year.
  v_new_year := extract(year from now())::integer;
  v_new_number := public.allocate_invoice_number(v_source.store_id,v_source.invoice_kind,v_new_year);

  insert into public.invoices(
    id,store_id,invoice_kind,internal_number,external_number,
    original_invoice_id,corrects_invoice_id,supplier_id,
    counterparty_name_snapshot,counterparty_phone_snapshot,
    issued_at,due_at,subtotal_toman,discount_toman,total_toman,
    notes,status,revision,device_id,idempotency_key,created_by
  )
  values(
    v_new_id,v_source.store_id,v_source.invoice_kind,v_new_number,v_source.external_number,
    v_source.original_invoice_id,v_source.id,v_source.supplier_id,
    v_source.counterparty_name_snapshot,v_source.counterparty_phone_snapshot,
    now(),v_source.due_at,v_source.subtotal_toman,v_source.discount_toman,v_source.total_toman,
    v_source.notes,'draft',1,p_device_id,gen_random_uuid(),(select auth.uid())
  );

  insert into public.invoice_items(
    id,store_id,invoice_id,product_id,product_name_snapshot,sku_snapshot,
    quantity,unit_name_snapshot,unit_price_toman,unit_cost_toman,cost_amount_toman,
    line_discount_toman,line_total_toman,revision
  )
  select
    gen_random_uuid(),ii.store_id,v_new_id,ii.product_id,ii.product_name_snapshot,ii.sku_snapshot,
    ii.quantity,ii.unit_name_snapshot,ii.unit_price_toman,ii.unit_cost_toman,ii.cost_amount_toman,
    ii.line_discount_toman,ii.line_total_toman,1
  from public.invoice_items ii
  where ii.store_id=v_source.store_id
    and ii.invoice_id=v_source.id
    and ii.deleted_at is null;

  get diagnostics v_item_count = row_count;

  insert into public.audit_logs(
    store_id,actor_user_id,device_id,action,entity_table,entity_id,before_data,after_data
  )
  values(
    v_source.store_id,(select auth.uid()),p_device_id,
    'create_correction_draft','invoices',v_new_id,
    jsonb_build_object('corrects_invoice_id',v_source.id,'source_status',v_source.status),
    jsonb_build_object('invoice_id',v_new_id,'internal_number',v_new_number,
      'invoice_kind',v_source.invoice_kind,'status','draft','copied_items',v_item_count)
  );

  return jsonb_build_object(
    'invoice_id',v_new_id,
    'corrects_invoice_id',v_source.id,
    'internal_number',v_new_number,
    'status','draft',
    'copied_items',v_item_count
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_stock_report(p_store_id uuid)
 RETURNS TABLE(product_id uuid, product_name text, sku text, barcode text, category_id uuid, category_name text, unit_name text, is_active boolean, stock_quantity numeric, inventory_value_toman numeric, missing_cost_movement_count bigint, inbound_quantity numeric, outbound_quantity numeric, last_movement_at timestamp with time zone, valuation_status text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH movement_totals AS (
    SELECT
      sm.store_id,
      sm.product_id,
      SUM(sm.quantity_delta)::numeric AS stock_quantity,
      SUM(CASE WHEN sm.cost_amount_toman IS NOT NULL
          THEN sign(sm.quantity_delta)*sm.cost_amount_toman
          ELSE sm.quantity_delta*sm.unit_cost_toman END)::numeric AS signed_stock_value,
      COUNT(*) FILTER (WHERE sm.cost_amount_toman IS NULL AND sm.unit_cost_toman IS NULL)::bigint AS missing_cost_count,
      SUM(sm.quantity_delta) FILTER (WHERE sm.quantity_delta > 0)::numeric AS inbound_quantity,
      -SUM(sm.quantity_delta) FILTER (WHERE sm.quantity_delta < 0)::numeric AS outbound_quantity,
      MAX(sm.occurred_at) AS last_movement_at
    FROM public.stock_movements sm
    WHERE sm.store_id = p_store_id
      AND sm.deleted_at IS NULL
    GROUP BY sm.store_id, sm.product_id
  )
  SELECT
    p.id,
    p.name,
    p.sku,
    p.barcode,
    p.category_id,
    pc.name,
    p.unit_name,
    p.is_active,
    COALESCE(mt.stock_quantity, 0)::numeric,
    CASE
      WHEN COALESCE(mt.stock_quantity, 0) = 0 THEN 0::numeric
      WHEN COALESCE(mt.stock_quantity, 0) < 0 THEN NULL::numeric
      WHEN COALESCE(mt.missing_cost_count, 0) > 0 THEN NULL::numeric
      ELSE mt.signed_stock_value
    END,
    COALESCE(mt.missing_cost_count, 0)::bigint,
    COALESCE(mt.inbound_quantity, 0)::numeric,
    COALESCE(mt.outbound_quantity, 0)::numeric,
    mt.last_movement_at,
    CASE
      WHEN COALESCE(mt.stock_quantity, 0) < 0 THEN 'negative_stock'
      WHEN COALESCE(mt.stock_quantity, 0) = 0 THEN 'zero_stock'
      WHEN COALESCE(mt.missing_cost_count, 0) > 0 THEN 'missing_cost'
      ELSE 'valued'
    END
  FROM public.products p
  LEFT JOIN public.product_categories pc
    ON pc.store_id = p.store_id AND pc.id = p.category_id
       AND pc.deleted_at IS NULL
  LEFT JOIN movement_totals mt
    ON mt.store_id = p.store_id AND mt.product_id = p.id
  WHERE p.store_id = p_store_id
    AND p.deleted_at IS NULL
  ORDER BY p.name, p.id;
$function$;

CREATE OR REPLACE FUNCTION public.sales_gross_profit_report(p_store_id uuid, p_from date, p_to date)
 RETURNS TABLE(sales_invoice_count bigint, return_invoice_count bigint, sales_total_toman numeric, sales_returns_total_toman numeric, net_sales_toman numeric, sales_cogs_known_toman numeric, returned_cogs_known_toman numeric, net_cogs_known_toman numeric, missing_cost_sale_lines bigint, missing_cost_return_lines bigint, missing_cost_quantity numeric, known_gross_profit_toman numeric, gross_profit_toman numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_timezone text;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN RAISE EXCEPTION 'store and date range are required'; END IF;
  IF p_from>p_to THEN RAISE EXCEPTION 'start date must not be after end date'; END IF;
  IF p_to-p_from>3660 THEN RAISE EXCEPTION 'date range cannot exceed 10 years'; END IF;
  SELECT s.timezone INTO v_timezone FROM public.stores s WHERE s.id=p_store_id AND s.deleted_at IS NULL;
  IF v_timezone IS NULL THEN RAISE EXCEPTION 'store not found or access denied'; END IF;
  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT i.id,i.invoice_kind,i.original_invoice_id,i.total_toman
    FROM public.invoices i
    WHERE i.store_id=p_store_id AND i.deleted_at IS NULL
      AND timezone(v_timezone,i.issued_at)::date BETWEEN p_from AND p_to
      AND ((i.invoice_kind='sale' AND i.status='settled')
        OR (i.invoice_kind='sale_return' AND i.status IN ('posted','partially_paid','settled')
          AND EXISTS (SELECT 1 FROM public.invoices original
            WHERE original.id=i.original_invoice_id AND original.store_id=i.store_id
              AND original.invoice_kind='sale' AND original.status='settled' AND original.deleted_at IS NULL)))
  ),
  sale_cost AS (
    SELECT i.id AS invoice_id,
      sum(coalesce(ii.cost_amount_toman,round(ii.quantity*ii.unit_cost_toman)::bigint))
        FILTER (WHERE ii.cost_amount_toman IS NOT NULL OR ii.unit_cost_toman IS NOT NULL)::numeric AS known_cogs,
      count(*) FILTER (WHERE ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL)::bigint AS missing_lines,
      coalesce(sum(ii.quantity) FILTER (WHERE ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL),0)::numeric AS missing_qty
    FROM eligible_invoices i JOIN public.invoice_items ii
      ON ii.store_id=p_store_id AND ii.invoice_id=i.id AND ii.deleted_at IS NULL
    WHERE i.invoice_kind='sale' GROUP BY i.id
  ),
  original_product_cost AS (
    SELECT ii.invoice_id,ii.product_id,
      CASE WHEN bool_or(ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL) THEN NULL
        ELSE sum(coalesce(ii.cost_amount_toman,round(ii.quantity*ii.unit_cost_toman)::bigint))::numeric/NULLIF(sum(ii.quantity),0) END AS weighted_unit_cost,
      bool_or(ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL) AS has_missing_cost
    FROM public.invoice_items ii JOIN public.invoices oi ON oi.id=ii.invoice_id AND oi.store_id=ii.store_id
    WHERE ii.store_id=p_store_id AND ii.deleted_at IS NULL
      AND oi.invoice_kind='sale' AND oi.status='settled' AND oi.deleted_at IS NULL
    GROUP BY ii.invoice_id,ii.product_id
  ),
  return_cost AS (
    SELECT r.id AS invoice_id,
      sum(coalesce(ri.cost_amount_toman,ri.quantity*opc.weighted_unit_cost))
        FILTER (WHERE ri.cost_amount_toman IS NOT NULL OR opc.weighted_unit_cost IS NOT NULL)::numeric AS known_cogs_reversed,
      count(*) FILTER (WHERE ri.cost_amount_toman IS NULL AND (opc.weighted_unit_cost IS NULL OR opc.has_missing_cost))::bigint AS missing_lines,
      coalesce(sum(ri.quantity) FILTER (WHERE ri.cost_amount_toman IS NULL AND (opc.weighted_unit_cost IS NULL OR opc.has_missing_cost)),0)::numeric AS missing_qty
    FROM eligible_invoices r JOIN public.invoice_items ri
      ON ri.store_id=p_store_id AND ri.invoice_id=r.id AND ri.deleted_at IS NULL
    LEFT JOIN original_product_cost opc ON opc.invoice_id=r.original_invoice_id AND opc.product_id=ri.product_id
    WHERE r.invoice_kind='sale_return' GROUP BY r.id
  ),
  totals AS (
    SELECT count(*) FILTER (WHERE i.invoice_kind='sale')::bigint AS sales_count,
      count(*) FILTER (WHERE i.invoice_kind='sale_return')::bigint AS returns_count,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale'),0)::numeric AS sales_total,
      coalesce(sum(i.total_toman) FILTER (WHERE i.invoice_kind='sale_return'),0)::numeric AS returns_total,
      coalesce(sum(sc.known_cogs),0)::numeric AS sales_cogs,
      coalesce(sum(rc.known_cogs_reversed),0)::numeric AS returns_cogs,
      coalesce(sum(sc.missing_lines),0)::bigint AS missing_sale_lines,
      coalesce(sum(rc.missing_lines),0)::bigint AS missing_return_lines,
      coalesce(sum(sc.missing_qty),0)::numeric+coalesce(sum(rc.missing_qty),0)::numeric AS missing_qty
    FROM eligible_invoices i
    LEFT JOIN sale_cost sc ON sc.invoice_id=i.id AND i.invoice_kind='sale'
    LEFT JOIN return_cost rc ON rc.invoice_id=i.id AND i.invoice_kind='sale_return'
  )
  SELECT t.sales_count,t.returns_count,t.sales_total,t.returns_total,
    t.sales_total-t.returns_total,t.sales_cogs,t.returns_cogs,t.sales_cogs-t.returns_cogs,
    t.missing_sale_lines,t.missing_return_lines,t.missing_qty,
    (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs),
    CASE WHEN t.missing_qty=0 THEN (t.sales_total-t.returns_total)-(t.sales_cogs-t.returns_cogs) ELSE NULL END
  FROM totals t;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sales_profit_by_product_report(p_store_id uuid, p_from date, p_to date)
 RETURNS TABLE(product_id uuid, product_name text, category_id uuid, category_name text, sold_quantity numeric, returned_quantity numeric, net_quantity numeric, net_sales_toman numeric, sales_cogs_known_toman numeric, returned_cogs_known_toman numeric, net_cogs_known_toman numeric, missing_cost_quantity numeric, known_gross_profit_toman numeric, gross_profit_toman numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_timezone text;
BEGIN
  IF p_store_id IS NULL OR p_from IS NULL OR p_to IS NULL THEN RAISE EXCEPTION 'store and date range are required'; END IF;
  IF p_from > p_to THEN RAISE EXCEPTION 'start date must not be after end date'; END IF;
  IF p_to-p_from > 3660 THEN RAISE EXCEPTION 'date range cannot exceed 10 years'; END IF;
  SELECT s.timezone INTO v_timezone FROM public.stores s WHERE s.id=p_store_id AND s.deleted_at IS NULL;
  IF v_timezone IS NULL THEN RAISE EXCEPTION 'store not found or access denied'; END IF;
  RETURN QUERY
  WITH sales AS (
    SELECT i.id,i.total_toman FROM public.invoices i
    WHERE i.store_id=p_store_id AND i.invoice_kind='sale' AND i.status='settled'
      AND i.deleted_at IS NULL AND timezone(v_timezone,i.issued_at)::date BETWEEN p_from AND p_to
  ),
  sale_rows AS (
    SELECT ii.product_id,ii.product_name_snapshot,ii.quantity,
      coalesce(ii.cost_amount_toman,round(ii.quantity*ii.unit_cost_toman)::bigint) AS cost,
      CASE WHEN ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL THEN ii.quantity ELSE 0 END AS missing_qty,
      ii.line_total_toman::numeric
        - (greatest(sum(ii.line_total_toman) OVER (PARTITION BY ii.invoice_id)-s.total_toman,0)
           * ii.line_total_toman::numeric
           / nullif(sum(ii.line_total_toman) OVER (PARTITION BY ii.invoice_id),0)) AS revenue
    FROM sales s JOIN public.invoice_items ii
      ON ii.store_id=p_store_id AND ii.invoice_id=s.id AND ii.deleted_at IS NULL
  ),
  sale_costs AS (
    SELECT ii.invoice_id,ii.product_id,
      CASE WHEN bool_or(ii.cost_amount_toman IS NULL AND ii.unit_cost_toman IS NULL) THEN NULL
        ELSE sum(coalesce(ii.cost_amount_toman,round(ii.quantity*ii.unit_cost_toman)::bigint))::numeric/nullif(sum(ii.quantity),0) END AS unit_cost
    FROM public.invoice_items ii JOIN public.invoices si ON si.id=ii.invoice_id AND si.store_id=ii.store_id
    WHERE ii.store_id=p_store_id AND ii.deleted_at IS NULL
      AND si.invoice_kind='sale' AND si.status='settled' AND si.deleted_at IS NULL
    GROUP BY ii.invoice_id,ii.product_id
  ),
  returns AS (
    SELECT r.id,r.original_invoice_id,r.total_toman FROM public.invoices r
    JOIN public.invoices o ON o.id=r.original_invoice_id AND o.store_id=r.store_id
    WHERE r.store_id=p_store_id AND r.invoice_kind='sale_return'
      AND r.status IN ('posted','partially_paid','settled') AND r.deleted_at IS NULL
      AND o.invoice_kind='sale' AND o.status='settled' AND o.deleted_at IS NULL
      AND timezone(v_timezone,r.issued_at)::date BETWEEN p_from AND p_to
  ),
  return_rows AS (
    SELECT ri.product_id,ri.product_name_snapshot,ri.quantity,
      coalesce(ri.cost_amount_toman,ri.quantity*sc.unit_cost) AS cost,
      CASE WHEN ri.cost_amount_toman IS NULL AND sc.unit_cost IS NULL THEN ri.quantity ELSE 0 END AS missing_qty,
      ri.line_total_toman::numeric
        - (greatest(sum(ri.line_total_toman) OVER (PARTITION BY ri.invoice_id)-r.total_toman,0)
           * ri.line_total_toman::numeric
           / nullif(sum(ri.line_total_toman) OVER (PARTITION BY ri.invoice_id),0)) AS revenue
    FROM returns r JOIN public.invoice_items ri
      ON ri.store_id=p_store_id AND ri.invoice_id=r.id AND ri.deleted_at IS NULL
    LEFT JOIN sale_costs sc ON sc.invoice_id=r.original_invoice_id AND sc.product_id=ri.product_id
  ),
  all_rows AS (
    SELECT sr.product_id,sr.product_name_snapshot,sr.quantity AS sold_qty,0::numeric AS returned_qty,
      sr.revenue AS sale_revenue,0::numeric AS return_revenue,
      coalesce(sr.cost,0)::numeric AS sale_cost,0::numeric AS return_cost,sr.missing_qty::numeric
    FROM sale_rows sr
    UNION ALL
    SELECT rr.product_id,rr.product_name_snapshot,0::numeric,rr.quantity::numeric,
      0::numeric,rr.revenue::numeric,0::numeric,coalesce(rr.cost,0)::numeric,rr.missing_qty::numeric
    FROM return_rows rr
  ),
  grouped AS (
    SELECT ar.product_id,max(ar.product_name_snapshot) AS snapshot_name,
      sum(ar.sold_qty)::numeric AS sold_qty,sum(ar.returned_qty)::numeric AS returned_qty,
      sum(ar.sale_revenue)::numeric AS sale_revenue,sum(ar.return_revenue)::numeric AS return_revenue,
      sum(ar.sale_cost)::numeric AS sale_cost,sum(ar.return_cost)::numeric AS return_cost,
      sum(ar.missing_qty)::numeric AS missing_qty
    FROM all_rows ar GROUP BY ar.product_id
  )
  SELECT g.product_id,coalesce(p.name,g.snapshot_name),p.category_id,pc.name,
    g.sold_qty,g.returned_qty,g.sold_qty-g.returned_qty,
    g.sale_revenue-g.return_revenue,g.sale_cost,g.return_cost,g.sale_cost-g.return_cost,
    g.missing_qty,(g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost),
    CASE WHEN g.missing_qty=0 THEN (g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost) ELSE NULL END
  FROM grouped g
  LEFT JOIN public.products p ON p.id=g.product_id AND p.store_id=p_store_id
  LEFT JOIN public.product_categories pc ON pc.id=p.category_id AND pc.store_id=p_store_id
  ORDER BY (g.sale_revenue-g.return_revenue)-(g.sale_cost-g.return_cost) DESC NULLS LAST,coalesce(p.name,g.snapshot_name);
END;
$function$;
