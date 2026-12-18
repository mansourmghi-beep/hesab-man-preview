-- Close the single-item sync RPC bypass for legacy stock commands.
-- The batch processor already skips stock_commands; the public single-item
-- wrapper reaches this core directly, so the core itself must fail closed.
-- Match the allowlist block with whitespace-tolerant regex because
-- pg_get_functiondef normalizes indentation independently of source migrations.

do $migration$
declare
  v_definition text;
  v_patched text;
begin
  v_definition := pg_get_functiondef(
    'private.process_sync_inbox_core(uuid)'::regprocedure
  );

  v_patched := regexp_replace(
    v_definition,
    $pattern$if[[:space:]]+v_inbox\.entity_table not in \('products','suppliers','staff','stock_commands'\)[[:space:]]+then[[:space:]]+raise exception 'entity type is not enabled for safe apply' using errcode = '22023';[[:space:]]+end if;$pattern$,
    $replacement$if v_inbox.entity_table = 'stock_commands' then
    raise exception 'stock_receipt_processor_not_available' using errcode = '55000';
  end if;
  if v_inbox.entity_table not in ('products','suppliers','staff') then
    raise exception 'entity type is not enabled for safe apply' using errcode = '22023';
  end if;$replacement$
  );

  if v_patched = v_definition then
    raise exception 'single_item_stock_guard_patch_point_missing';
  end if;

  execute v_patched;
end;
$migration$;
