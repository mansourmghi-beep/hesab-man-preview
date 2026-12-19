
create or replace function private.next_invoice_number(
  p_store_id uuid,
  p_invoice_kind text,
  p_year integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_number bigint;
begin
  if p_year is null or p_year < 1 or p_year > 9999 then
    raise exception 'invalid_sequence_year';
  end if;
  if p_invoice_kind not in ('sale','purchase','sale_return','purchase_return') then
    raise exception 'invalid_invoice_kind';
  end if;
  if not private.has_store_role(p_store_id,array['owner','admin','manager','cashier']::text[]) then
    raise exception 'not_authorized';
  end if;

  -- Internal invoice numbers are unique across the whole store, not per kind.
  -- Serialize allocation by store/year so different invoice kinds cannot collide.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_store_id::text || ':' || p_year::text,0)
  );

  select greatest(
    coalesce((
      select max(s.last_number)
      from public.invoice_sequences s
      where s.store_id=p_store_id and s.sequence_year=p_year
    ),0),
    coalesce((
      select max(substring(i.internal_number from '^[0-9]{1,4}-([0-9]+)$')::bigint)
      from public.invoices i
      where i.store_id=p_store_id
        and i.deleted_at is null
        and i.internal_number ~ ('^' || p_year::text || '-[0-9]+$')
    ),0)
  ) + 1
  into v_number;

  insert into public.invoice_sequences(store_id,invoice_kind,sequence_year,last_number)
  values(p_store_id,p_invoice_kind,p_year,v_number)
  on conflict (store_id,invoice_kind,sequence_year)
  do update set last_number=greatest(public.invoice_sequences.last_number,excluded.last_number),
                updated_at=now();

  return p_year::text || '-' || lpad(v_number::text,6,'0');
end;
$$;
