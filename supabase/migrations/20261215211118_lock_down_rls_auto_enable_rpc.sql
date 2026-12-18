-- Historical hardening step: the legacy helper may not exist on a clean replay.
-- If it exists, keep the original intent and revoke all client execution.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end
$$;
