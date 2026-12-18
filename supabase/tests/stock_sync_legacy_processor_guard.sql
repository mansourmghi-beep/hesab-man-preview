-- Verify that stock commands cannot enter the legacy inbox processor.
do $$
declare
  v_definition text;
begin
  select pg_get_functiondef('private.process_sync_inbox_batch_core(uuid,integer)'::regprocedure)
    into v_definition;
  if position('entity_table <> ''stock_commands''' in v_definition) = 0 then
    raise exception 'legacy_stock_processor_guard_missing';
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
