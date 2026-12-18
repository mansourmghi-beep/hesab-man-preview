-- Schema-only checks for the dormant stock receipt foundation.
-- Run against the disposable local Supabase database after db reset.

do $test$
declare
  v_table oid := to_regclass('public.stock_operation_receipts');
  v_rls boolean;
  v_trigger_count integer;
  v_constraint_count integer;
begin
  if v_table is null then
    raise exception 'stock_operation_receipts_table_missing';
  end if;

  select c.relrowsecurity into v_rls
  from pg_class c where c.oid = v_table;
  if not v_rls then raise exception 'stock_operation_receipts_rls_not_enabled'; end if;

  if has_table_privilege('authenticated', v_table, 'SELECT')
     or has_table_privilege('authenticated', v_table, 'INSERT')
     or has_table_privilege('authenticated', v_table, 'UPDATE')
     or has_table_privilege('authenticated', v_table, 'DELETE') then
    raise exception 'authenticated_role_has_direct_receipt_table_access';
  end if;

  select count(*) into v_trigger_count
  from pg_trigger
  where tgrelid = v_table and not tgisinternal
    and tgname = 'stock_operation_receipts_guard_mutation'
    and tgenabled <> 'D';
  if v_trigger_count <> 1 then
    raise exception 'stock_operation_receipt_guard_trigger_missing';
  end if;

  select count(*) into v_constraint_count
  from pg_constraint
  where conrelid = v_table
    and contype in ('p','u','f','c');
  if v_constraint_count < 8 then
    raise exception 'stock_operation_receipt_constraints_incomplete';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'stock_operation_receipts_queued_idx'
  ) then
    raise exception 'stock_operation_receipt_queue_index_missing';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'stock_operation_receipts_product_ids_idx'
  ) then
    raise exception 'stock_operation_receipt_product_index_missing';
  end if;
end;
$test$;

select 'stock_operation_receipt_schema_ok' as result;
