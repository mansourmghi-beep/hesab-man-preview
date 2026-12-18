-- Close the single-item sync RPC bypass for legacy stock commands.
-- Until the receipt processor is implemented, remove stock_commands from the
-- single-item core allowlist. The core then rejects them before any legacy
-- apply_offline_stock_batch_core branch can execute.

do $migration$
declare
  v_definition text;
  v_patched text;
  v_old text := '(''products'',''suppliers'',''staff'',''stock_commands'',''store_expenses'')';
  v_new text := '(''products'',''suppliers'',''staff'',''store_expenses'')';
begin
  v_definition := pg_get_functiondef(
    'private.process_sync_inbox_core(uuid)'::regprocedure
  );

  if position(v_old in v_definition) = 0 then
    raise exception 'single_item_stock_guard_patch_point_missing';
  end if;

  v_patched := replace(v_definition, v_old, v_new);
  if v_patched = v_definition then
    raise exception 'single_item_stock_guard_patch_failed';
  end if;

  execute v_patched;
end;
$migration$;
