
create or replace function public.get_invoice_related_history(p_invoice_id uuid)
returns table (
  invoice_id uuid,
  invoice_kind text,
  internal_number text,
  external_number text,
  status text,
  issued_at timestamptz,
  total_toman bigint,
  corrects_invoice_id uuid,
  original_invoice_id uuid,
  relation_kind text
)
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  v_store_id uuid;
  v_root_id uuid;
begin
  select i.store_id,
         coalesce(i.corrects_invoice_id, i.original_invoice_id, i.id)
    into v_store_id, v_root_id
  from public.invoices i
  where i.id = p_invoice_id
    and i.deleted_at is null;

  if v_store_id is null then
    raise exception 'invoice_not_found';
  end if;

  if not private.is_store_member(v_store_id) then
    raise exception 'not_authorized';
  end if;

  return query
  with family as (
    select i.id, i.invoice_kind, i.internal_number, i.external_number,
           i.status, i.issued_at, i.total_toman,
           i.corrects_invoice_id, i.original_invoice_id
    from public.invoices i
    where i.store_id = v_store_id
      and i.deleted_at is null
      and (
        i.id = v_root_id
        or i.corrects_invoice_id = v_root_id
        or i.original_invoice_id = v_root_id
        or i.original_invoice_id in (
          select c.id
          from public.invoices c
          where c.store_id = v_store_id
            and c.corrects_invoice_id = v_root_id
            and c.deleted_at is null
        )
      )
  )
  select f.id, f.invoice_kind, f.internal_number, f.external_number,
         f.status, f.issued_at, f.total_toman,
         f.corrects_invoice_id, f.original_invoice_id,
         case
           when f.id = v_root_id then 'original'
           when f.corrects_invoice_id is not null then 'correction'
           when f.original_invoice_id is not null then 'return'
           else 'related'
         end
  from family f
  order by f.issued_at, f.internal_number nulls last;
end;
$function$;

revoke all on function public.get_invoice_related_history(uuid) from public, anon;
grant execute on function public.get_invoice_related_history(uuid) to authenticated;
