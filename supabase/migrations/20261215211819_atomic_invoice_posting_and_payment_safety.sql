
-- Strong idempotency and numbering guarantees for the isolated test project.
create unique index if not exists invoices_store_internal_number_uq
  on public.invoices(store_id, internal_number)
  where internal_number is not null and deleted_at is null;

create unique index if not exists invoices_store_idempotency_uq
  on public.invoices(store_id, idempotency_key)
  where idempotency_key is not null;

create unique index if not exists payments_store_idempotency_uq
  on public.payments(store_id, idempotency_key)
  where idempotency_key is not null;

create unique index if not exists stock_movements_store_idempotency_uq
  on public.stock_movements(store_id, idempotency_key)
  where idempotency_key is not null;

create or replace function public.post_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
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
    select product_id,quantity,unit_cost_toman,product_name_snapshot
    from public.invoice_items
    where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null
    order by id
  loop
    v_delta := case
      when v_invoice.invoice_kind in ('purchase','sale_return') then v_item.quantity
      when v_invoice.invoice_kind in ('sale','purchase_return') then -v_item.quantity
    end;
    insert into public.stock_movements(
      store_id,product_id,movement_type,quantity_delta,unit_cost_toman,
      source_type,source_id,occurred_at,created_by
    ) values (
      v_invoice.store_id,v_item.product_id,v_invoice.invoice_kind,v_delta,
      v_item.unit_cost_toman,'invoice',p_invoice_id,v_invoice.issued_at,(select auth.uid())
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
$$;

create or replace function public.record_invoice_payment(
  p_invoice_id uuid,
  p_kind text,
  p_method text,
  p_amount_toman bigint,
  p_paid_at timestamptz default now(),
  p_is_cleared boolean default true,
  p_reference_number text default null,
  p_notes text default null
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_allocated bigint;
  v_cleared bigint;
  v_payment_id uuid;
begin
  select * into v_invoice
  from public.invoices
  where id=p_invoice_id and deleted_at is null
  for update;

  if not found then raise exception 'invoice_not_found'; end if;
  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status not in ('posted','partially_paid','settled') then
    raise exception 'invoice_not_posted';
  end if;
  if p_amount_toman is null or p_amount_toman<=0 then raise exception 'invalid_amount'; end if;

  if not (
    (v_invoice.invoice_kind='sale' and p_kind in ('receipt','debt_collection'))
    or (v_invoice.invoice_kind='purchase' and p_kind='supplier_payment')
    or (v_invoice.invoice_kind='sale_return' and p_kind='refund_out')
    or (v_invoice.invoice_kind='purchase_return' and p_kind='refund_in')
  ) then raise exception 'payment_kind_invoice_mismatch'; end if;

  if p_method not in ('cash','card','transfer','credit','cheque','other') then
    raise exception 'invalid_payment_method';
  end if;
  if p_method<>'cheque' and not p_is_cleared then
    raise exception 'only_cheques_can_be_pending';
  end if;

  select coalesce(sum(pa.amount_toman),0)::bigint,
         coalesce(sum(pa.amount_toman) filter (where p.is_cleared),0)::bigint
  into v_allocated,v_cleared
  from public.payment_allocations pa
  join public.payments p on p.id=pa.payment_id and p.deleted_at is null
  where pa.store_id=v_invoice.store_id and pa.invoice_id=p_invoice_id;

  if v_allocated+p_amount_toman>v_invoice.total_toman then
    raise exception 'payment_exceeds_invoice_balance';
  end if;

  insert into public.payments(
    store_id,payment_kind,method,amount_toman,paid_at,is_cleared,
    reference_number,counterparty_name_snapshot,notes,created_by
  ) values (
    v_invoice.store_id,p_kind,p_method,p_amount_toman,p_paid_at,p_is_cleared,
    p_reference_number,v_invoice.counterparty_name_snapshot,p_notes,(select auth.uid())
  ) returning id into v_payment_id;

  insert into public.payment_allocations(store_id,payment_id,invoice_id,amount_toman)
  values(v_invoice.store_id,v_payment_id,p_invoice_id,p_amount_toman);

  if p_is_cleared then v_cleared:=v_cleared+p_amount_toman; end if;
  update public.invoices
  set status=case when v_cleared>=total_toman then 'settled'
                  when v_cleared>0 then 'partially_paid'
                  else 'posted' end,
      updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  insert into public.audit_logs(store_id,actor_user_id,action,entity_table,entity_id,after_data)
  values(v_invoice.store_id,(select auth.uid()),'payment','payments',v_payment_id,
    jsonb_build_object('invoice_id',p_invoice_id,'amount_toman',p_amount_toman,'method',p_method,'is_cleared',p_is_cleared));

  return v_payment_id;
end;
$$;

-- RPCs are callable only by signed-in members; row-level checks remain inside each function.
revoke all on function public.post_invoice(uuid) from public, anon;
grant execute on function public.post_invoice(uuid) to authenticated;
revoke all on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) from public, anon;
grant execute on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) to authenticated;
revoke all on function public.allocate_invoice_number(uuid,text,integer) from public, anon;
grant execute on function public.allocate_invoice_number(uuid,text,integer) to authenticated;
revoke all on function private.next_invoice_number(uuid,text,integer) from public, anon, authenticated;
