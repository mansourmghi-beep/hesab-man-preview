-- Verify that legacy manual-stock public RPCs cannot bypass the receipt protocol.
-- The public wrappers remain present for API compatibility, but are SECURITY INVOKER.
-- Their private mutation cores must not be executable by authenticated users.
do $$
declare
  v_public regprocedure;
  v_private regprocedure;
  v_security_definer boolean;
begin
  -- Opening stock wrapper remains an authenticated API symbol but cannot cross
  -- into its private implementation because the caller lacks core EXECUTE.
  v_public := to_regprocedure('public.set_opening_stock(uuid,uuid,numeric,bigint,uuid,uuid,text)');
  v_private := to_regprocedure('private.set_opening_stock_core(uuid,uuid,numeric,bigint,uuid,uuid,text)');
  if v_public is null or v_private is null then
    raise exception 'opening_stock_rpc_or_core_missing';
  end if;
  select prosecdef into v_security_definer from pg_proc where oid=v_public;
  if v_security_definer then raise exception 'opening_stock_wrapper_must_not_be_security_definer'; end if;
  if not has_function_privilege('authenticated',v_public,'EXECUTE') then
    raise exception 'opening_stock_public_rpc_grant_missing';
  end if;
  if has_function_privilege('authenticated',v_private,'EXECUTE') then
    raise exception 'authenticated_can_execute_opening_stock_core';
  end if;

  v_public := to_regprocedure('public.adjust_stock(uuid,uuid,text,numeric,bigint,uuid,uuid,text)');
  v_private := to_regprocedure('private.adjust_stock_core(uuid,uuid,text,numeric,bigint,uuid,uuid,text)');
  if v_public is null or v_private is null then
    raise exception 'adjust_stock_rpc_or_core_missing';
  end if;
  select prosecdef into v_security_definer from pg_proc where oid=v_public;
  if v_security_definer then raise exception 'adjust_stock_wrapper_must_not_be_security_definer'; end if;
  if not has_function_privilege('authenticated',v_public,'EXECUTE') then
    raise exception 'adjust_stock_public_rpc_grant_missing';
  end if;
  if has_function_privilege('authenticated',v_private,'EXECUTE') then
    raise exception 'authenticated_can_execute_adjust_stock_core';
  end if;

  v_public := to_regprocedure('public.apply_offline_stock_batch(uuid,uuid,jsonb)');
  v_private := to_regprocedure('private.apply_offline_stock_batch_core(uuid,uuid,jsonb)');
  if v_public is null or v_private is null then
    raise exception 'offline_stock_batch_rpc_or_core_missing';
  end if;
  select prosecdef into v_security_definer from pg_proc where oid=v_public;
  if v_security_definer then raise exception 'offline_stock_batch_wrapper_must_not_be_security_definer'; end if;
  if not has_function_privilege('authenticated',v_public,'EXECUTE') then
    raise exception 'offline_stock_batch_public_rpc_grant_missing';
  end if;
  if has_function_privilege('authenticated',v_private,'EXECUTE') then
    raise exception 'authenticated_can_execute_offline_stock_batch_core';
  end if;
end;
$$;

select 'stock_manual_rpc_access_boundary_ok' as result;
