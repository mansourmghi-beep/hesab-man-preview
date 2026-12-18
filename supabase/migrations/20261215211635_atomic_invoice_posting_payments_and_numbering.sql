
-- Atomic, store-scoped invoice numbering. Persian year is supplied by the trusted client.
create or replace function private.next_invoice_number(
  p_store_id uuid, p_invoice_kind text, p_year integer
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_number bigint;
begin
  if not private.has_store_role(p_store_id, array['owner','admin','manager']::text[]) then
    raise exception 'not_authorized';
  end if;
  insert into public.invoice_sequences(store_id,invoice_kind,sequence_year,last_number)
  values (p_store_id,p_invoice_kind,p_year,1)
  on conflict (store_id,invoice_kind,sequence_year)
  do update set last_number=public.invoice_sequences.last_number+1,
                updated_at=now()
  returning last_number into v_number;
  return p_year::text || '-' || lpad(v_number::text,6,'0');
end;
$$;

create or replace function public.allocate_invoice_number(
  p_store_id uuid, p_invoice_kind text, p_year integer
) returns text
language sql
security invoker
set search_path = ''
as $$
  select private.next_invoice_number(p_store_id,p_invoice_kind,p_year);
$$;

revoke all on function private.next_invoice_number(uuid,text,integer) from public,anon,authenticated;
grant execute on function private.next_invoice_number(uuid,text,integer) to authenticated;
grant execute on function public.allocate_invoice_number(uuid,text,integer) to authenticated;

-- Post a draft invoice and its inventory movements as one transaction.
create or replace function public.post_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_subtotal bigint;
  v_total bigint;
  v_item record;
  v_delta numeric(18,3);
  v_count integer := 0;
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

  select coalesce(sum(quantity*unit_price_toman),0)::bigint,
         coalesce(sum(line_total_toman),0)::bigint,
         count(*)::int
  into v_subtotal,v_total,v_count
  from public.invoice_items
  where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null;

  if v_count=0 then raise exception 'invoice_has_no_items'; end if;
  if v_invoice.discount_toman > v_subtotal then raise exception 'discount_exceeds_subtotal'; end if;
  if v_total <> v_subtotal-v_invoice.discount_toman then
    raise exception 'invoice_total_mismatch';
  end if;

  for v_item in
    select product_id,quantity,unit_cost_toman,product_name_snapshot
    from public.invoice_items
    where store_id=v_invoice.store_id and invoice_id=p_invoice_id and deleted_at is null
    order by id
  loop
    if v_item.product_id is null then raise exception 'invoice_item_missing_product'; end if;
    v_delta := case
      when v_invoice.invoice_kind in ('purchase','sale_return') then v_item.quantity
      when v_invoice.invoice_kind in ('sale','purchase_return') then -v_item.quantity
    end;
    if v_delta < 0 then
      perform 1 from public.products
      where store_id=v_invoice.store_id and id=v_item.product_id
      for update;
      if (select coalesce(sum(sm.quantity_delta),0)
          from public.stock_movements sm
          where sm.store_id=v_invoice.store_id and sm.product_id=v_item.product_id
            and sm.deleted_at is null) + v_delta < 0 then
        raise exception 'insufficient_stock_for_product %',v_item.product_name_snapshot;
      end if;
    end if;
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
  return jsonb_build_object('invoice_id',p_invoice_id,'status','posted','stock_movements',v_count);
end;
$$;

-- Record a payment and its invoice allocation atomically.
create or replace function public.record_invoice_payment(
  p_invoice_id uuid,
  p_kind text,
  p_method text,
  p_amount_toman bigint,
  p_paid_at timestamptz default now(),
  p_is_cleared boolean default true,
  p_reference_number text default null,
  p_notes text default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_allocated bigint;
  v_payment_id uuid;
begin
  select * into v_invoice
  from public.invoices where id=p_invoice_id and deleted_at is null
  for update;
  if not found then raise exception 'invoice_not_found'; end if;
  if not private.has_store_role(v_invoice.store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;
  if v_invoice.status not in ('posted','partially_paid','settled') then
    raise exception 'invoice_not_posted';
  end if;
  if p_amount_toman is null or p_amount_toman<=0 then raise exception 'invalid_amount'; end if;
  if p_kind not in ('receipt','supplier_payment','refund_out','refund_in','debt_collection') then
    raise exception 'invalid_payment_kind';
  end if;
  if p_method not in ('cash','card','transfer','credit','cheque','other') then
    raise exception 'invalid_payment_method';
  end if;

  select coalesce(sum(pa.amount_toman),0)::bigint into v_allocated
  from public.payment_allocations pa
  join public.payments p on p.id=pa.payment_id and p.deleted_at is null
  where pa.store_id=v_invoice.store_id and pa.invoice_id=p_invoice_id;

  if p_kind in ('receipt','supplier_payment','debt_collection') and v_allocated+p_amount_toman>v_invoice.total_toman then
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

  update public.invoices
  set status=case when v_allocated+p_amount_toman>=total_toman then 'settled' else 'partially_paid' end,
      updated_at=now(),revision=revision+1
  where id=p_invoice_id;

  return v_payment_id;
end;
$$;

grant execute on function public.post_invoice(uuid) to authenticated;
grant execute on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) to authenticated;
