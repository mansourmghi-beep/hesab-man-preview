-- Verify that stock commands cannot enter either legacy inbox processor path.
do $$
declare
  v_definition text;
  v_public_definition text;
begin
  select pg_get_functiondef('private.process_sync_inbox_batch_core(uuid,integer)'::regprocedure)
    into v_definition;
  if position('entity_table <> ''stock_commands''' in v_definition) = 0 then
    raise exception 'legacy_stock_batch_processor_guard_missing';
  end if;

  -- The single-item core must no longer allow stock_commands. Its older
  -- stock branch remains unreachable until the receipt processor replaces it.
  select pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure)
    into v_definition;
  if position('(''products'',''suppliers'',''staff'',''stock_commands'',''store_expenses'')' in v_definition) > 0 then
    raise exception 'legacy_stock_single_item_allowlist_still_open';
  end if;
  if position('(''products'',''suppliers'',''staff'',''store_expenses'')' in v_definition) = 0 then
    raise exception 'single_item_sync_allowlist_unexpected';
  end if;
  if position('private.apply_offline_stock_batch_core' in v_definition) = 0 then
    raise exception 'legacy_stock_single_item_branch_missing_for_guard_review';
  end if;

  select pg_get_functiondef('public.process_sync_inbox(uuid)'::regprocedure)
    into v_public_definition;
  if position('private.process_sync_inbox_core' in v_public_definition) = 0 then
    raise exception 'single_item_sync_rpc_core_route_missing';
  end if;
  if not has_function_privilege('authenticated','public.process_sync_inbox(uuid)','EXECUTE') then
    raise exception 'single_item_sync_rpc_contract_changed_unexpectedly';
  end if;

  select pg_get_functiondef('private.receive_sync_batch_core(uuid,uuid,jsonb)'::regprocedure)
    into v_definition;
  if position('staff_personal_expense_commands' in v_definition) = 0
     or position('independent_payment_commands' in v_definition) = 0
     or position('payment_commands' in v_definition) = 0
     or position('invoice_items' in v_definition) = 0 then
    raise exception 'supported_sync_entity_regression';
  end if;
  if position('stock_command_sequence_invalid' in v_definition) = 0
     or position('stock_command_basis_invalid' in v_definition) = 0 then
    raise exception 'stock_sync_metadata_validation_missing';
  end if;
end;
$$;
