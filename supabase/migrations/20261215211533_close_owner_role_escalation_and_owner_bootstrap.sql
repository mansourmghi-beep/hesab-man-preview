
create or replace function private.has_store_role(p_store_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.stores s
    where s.id = p_store_id
      and s.owner_user_id = (select auth.uid())
      and 'owner' = any(p_roles)
  ) or exists (
    select 1 from public.store_members sm
    where sm.store_id = p_store_id
      and sm.user_id = (select auth.uid())
      and sm.deleted_at is null
      and sm.role = any(p_roles)
  );
$$;

drop policy if exists store_members_insert_owner_admin on public.store_members;
create policy store_members_insert_owner_admin on public.store_members
for insert to authenticated
with check (
  (
    exists (select 1 from public.stores s
            where s.id = store_id and s.owner_user_id = (select auth.uid()))
    and role in ('owner','admin','manager','cashier','viewer')
  )
  or (
    private.has_store_role(store_id, array['admin']::text[])
    and role in ('manager','cashier','viewer')
  )
);

drop policy if exists store_members_update_owner_admin on public.store_members;
create policy store_members_update_owner_admin on public.store_members
for update to authenticated
using (
  exists (select 1 from public.stores s
          where s.id = store_id and s.owner_user_id = (select auth.uid()))
  or private.has_store_role(store_id, array['admin']::text[])
)
with check (
  (
    exists (select 1 from public.stores s
            where s.id = store_id and s.owner_user_id = (select auth.uid()))
    and role in ('owner','admin','manager','cashier','viewer')
  )
  or (
    private.has_store_role(store_id, array['admin']::text[])
    and role in ('manager','cashier','viewer')
  )
);
