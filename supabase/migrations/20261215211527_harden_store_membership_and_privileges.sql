
-- Remove broad table privileges; anon must never access application tables.
revoke all privileges on all tables in schema public from anon, authenticated;
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke all privileges on all tables in schema public from anon;

-- Store membership helpers. SECURITY DEFINER is restricted to this private schema,
-- uses an empty search_path, and reads only the membership table.
create or replace function private.has_store_role(p_store_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.store_members sm
    where sm.store_id = p_store_id
      and sm.user_id = (select auth.uid())
      and sm.deleted_at is null
      and sm.role = any(p_roles)
  );
$$;

revoke all on function private.has_store_role(uuid,text[]) from public, anon;
grant execute on function private.has_store_role(uuid,text[]) to authenticated;

-- Replace overly broad member policies.
drop policy if exists store_members_select_self on public.store_members;
drop policy if exists store_members_insert_owner on public.store_members;
drop policy if exists store_members_update_owner on public.store_members;
drop policy if exists store_members_delete_owner on public.store_members;

create policy store_members_select_self_or_owner on public.store_members
for select to authenticated
using (
  user_id = (select auth.uid())
  or exists (
    select 1 from public.stores s
    where s.id = store_id and s.owner_user_id = (select auth.uid())
  )
  or private.has_store_role(store_id, array['owner','admin']::text[])
);

create policy store_members_insert_owner_admin on public.store_members
for insert to authenticated
with check (
  exists (
    select 1 from public.stores s
    where s.id = store_id and s.owner_user_id = (select auth.uid())
  )
  or private.has_store_role(store_id, array['owner','admin']::text[])
);

create policy store_members_update_owner_admin on public.store_members
for update to authenticated
using (
  exists (
    select 1 from public.stores s
    where s.id = store_id and s.owner_user_id = (select auth.uid())
  )
  or private.has_store_role(store_id, array['owner','admin']::text[])
)
with check (
  exists (
    select 1 from public.stores s
    where s.id = store_id and s.owner_user_id = (select auth.uid())
  )
  or private.has_store_role(store_id, array['owner','admin']::text[])
);

create policy store_members_delete_owner_admin on public.store_members
for delete to authenticated
using (
  exists (
    select 1 from public.stores s
    where s.id = store_id and s.owner_user_id = (select auth.uid())
  )
  or private.has_store_role(store_id, array['owner','admin']::text[])
);

-- Replace all-member full access with role-aware policies.
do $$
declare t text;
begin
  foreach t in array array[
    'devices','product_categories','products','stock_movements','suppliers','invoices',
    'invoice_sequences','invoice_items','payments','payment_allocations','checks',
    'store_expenses','staff','staff_transactions','staff_personal_expenses',
    'store_settings','sync_changes','audit_logs'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_store_member_all', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (private.is_store_member(store_id))',
      t || '_member_select', t
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (private.has_store_role(store_id, array[''owner'',''admin'',''manager'',''cashier'']::text[]))',
      t || '_authorized_insert', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (private.has_store_role(store_id, array[''owner'',''admin'',''manager'']::text[])) with check (private.has_store_role(store_id, array[''owner'',''admin'',''manager'']::text[]))',
      t || '_manager_update', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (private.has_store_role(store_id, array[''owner'',''admin'']::text[]))',
      t || '_admin_delete', t
    );
  end loop;
end $$;

-- Store owners always retain access even if membership row is not yet created.
create or replace function private.is_store_member(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.stores s
    where s.id = p_store_id and s.owner_user_id = (select auth.uid())
  ) or exists (
    select 1 from public.store_members sm
    where sm.store_id = p_store_id
      and sm.user_id = (select auth.uid())
      and sm.deleted_at is null
  );
$$;
revoke all on function private.is_store_member(uuid) from public, anon;
grant execute on function private.is_store_member(uuid) to authenticated;
