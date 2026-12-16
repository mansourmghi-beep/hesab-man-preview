-- Preserve dependency order when a device submits related offline commands.
-- Master rows must exist before invoices/stock/payments that reference them.
create or replace function private.process_sync_inbox_batch_core(
  p_store_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_item record;
  v_result jsonb;
  v_state text;
  v_message text;
  v_results jsonb := '[]'::jsonb;
  v_applied integer := 0;
  v_conflicts integer := 0;
  v_rejected integer := 0;
  v_retryable integer := 0;
begin
  if v_actor is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if not private.has_store_role(p_store_id, array['owner','admin','manager']::text[]) then
    raise exception 'manager_role_required' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'invalid_batch_limit' using errcode = '22023';
  end if;

  for v_item in
    select id
    from public.sync_inbox
    where store_id = p_store_id and status = 'queued'
    order by
      case
        -- Master records first: products, suppliers, staff and expense obligations.
        when operation <> 'delete'
          and entity_table in ('products','suppliers','staff','store_expenses') then 0
        -- Remove dependent invoice rows before cancelling their invoice.
        when operation = 'delete' and entity_table = 'invoice_items' then 1
        when operation = 'delete' and entity_table = 'invoices' then 2
        -- Parent invoices before their lines.
        when operation <> 'delete' and entity_table = 'invoices'
          and payload->>'invoice_kind' in ('sale','purchase') then 3
        when operation <> 'delete' and entity_table = 'invoices'
          and payload->>'invoice_kind' in ('sale_return','purchase_return') then 4
        when operation <> 'delete' and entity_table = 'invoices' then 4
        when operation <> 'delete' and entity_table = 'invoice_items' then 5
        -- Invoice payments and stock commands only after their referenced rows exist.
        when entity_table in ('payment_commands','stock_commands') then 6
        -- Independent payments depend on expense/staff master records.
        when entity_table = 'independent_payment_commands' then 7
        -- Product archival comes after any queued stock commands.
        when operation = 'delete' and entity_table = 'products' then 8
        else 9
      end,
      received_at,
      id
    limit p_limit
    for update skip locked
  loop
    begin
      v_result := private.process_sync_inbox_core(v_item.id);
      if v_result->>'status' in ('applied','recorded','already_recorded') then
        v_applied := v_applied + 1;
      elsif v_result->>'status' = 'conflict' then
        v_conflicts := v_conflicts + 1;
      elsif v_result->>'status' = 'rejected' then
        v_rejected := v_rejected + 1;
      end if;
      v_results := v_results || jsonb_build_array(
        jsonb_build_object('inbox_id', v_item.id, 'result', v_result)
      );
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
      if v_state in ('22023','23514','22003','22P02','23502','23503','23505','55000') then
        update public.sync_inbox
        set status = 'rejected',
            processed_at = now(),
            result = jsonb_build_object(
              'status', 'rejected',
              'error_code', v_state,
              'reason', left(v_message, 500)
            )
        where id = v_item.id;
        v_rejected := v_rejected + 1;
        v_results := v_results || jsonb_build_array(
          jsonb_build_object('inbox_id', v_item.id, 'status', 'rejected', 'error_code', v_state)
        );
      else
        v_retryable := v_retryable + 1;
        v_results := v_results || jsonb_build_array(
          jsonb_build_object('inbox_id', v_item.id, 'status', 'retryable', 'error_code', v_state)
        );
      end if;
    end;
  end loop;

  return jsonb_build_object(
    'store_id', p_store_id,
    'processed', jsonb_array_length(v_results),
    'applied', v_applied,
    'conflicts', v_conflicts,
    'rejected', v_rejected,
    'retryable', v_retryable,
    'results', v_results
  );
end;
$function$;
