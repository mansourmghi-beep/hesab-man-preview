-- Close the single-item sync RPC bypass for legacy stock commands.
-- The batch processor already skips stock_commands; the public single-item
-- wrapper reaches this core directly, so the core itself must fail closed.

do $migration$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  v_definition := pg_get_functiondef(
    'private.process_sync_inbox_core(uuid)'::regprocedure
  );

  -- Match only the allowlist check, without relying on trailing whitespace.
  v_old := $old$  if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands') then
    raise exception 'entity type is not enabled for safe apply' using errcode = '22023';
  end if;$old$;

  v_new := $new$  if v_inbox.entity_table = 'stock_commands' then
    raise exception 'stock_receipt_processor_not_available' using errcode = '55000';
  end if;
  if v_inbox.entity_table not in ('products','suppliers','staff') then
    raise exception 'entity type is not enabled for safe apply' using errcode = '22023';
  end if;$new$;

  if position(v_old in v_definition) = 0 then
    raise exception 'single_item_stock_guard_patch_point_missing';
  end if;

  execute replace(v_definition, v_old, v_new);
end;
$migration$;
