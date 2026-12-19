-- Durable server-owned receipt foundation for ordered offline stock operations.
-- This migration intentionally does not route any stock RPC or sync path yet.
-- The protocol must be wired end-to-end before this table is used for writes.

create table public.stock_operation_receipts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  device_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  device_sequence bigint not null check (device_sequence > 0),
  command_id uuid not null,
  operation_kind text not null
    check (operation_kind in ('manual_stock','invoice_post','invoice_cancel')),
  entity_id uuid not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  affected_product_ids uuid[] not null
    check (
      cardinality(affected_product_ids) > 0
      and array_position(affected_product_ids, null) is null
    ),
  stock_basis jsonb not null check (jsonb_typeof(stock_basis) = 'object'),
  status text not null default 'queued'
    check (status in ('queued','applied','conflict','rejected','blocked')),
  result jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (store_id, device_id, device_sequence),
  unique (store_id, command_id),
  foreign key (store_id, device_id)
    references public.devices(store_id, id) on delete restrict,
  check (
    (status = 'queued' and processed_at is null)
    or
    (status <> 'queued' and processed_at is not null)
  )
);

create index stock_operation_receipts_queued_idx
  on public.stock_operation_receipts(store_id, created_at, id)
  where status = 'queued';

create index stock_operation_receipts_product_ids_idx
  on public.stock_operation_receipts using gin(affected_product_ids);

alter table public.stock_operation_receipts enable row level security;
revoke all on public.stock_operation_receipts from public, anon, authenticated;

create or replace function private.guard_stock_operation_receipt_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'stock_operation_receipts_are_immutable' using errcode = '55000';
  end if;

  if row(
    new.id, new.store_id, new.device_id, new.actor_user_id,
    new.device_sequence, new.command_id, new.operation_kind,
    new.entity_id, new.payload, new.payload_hash,
    new.affected_product_ids, new.stock_basis, new.created_at
  ) is distinct from row(
    old.id, old.store_id, old.device_id, old.actor_user_id,
    old.device_sequence, old.command_id, old.operation_kind,
    old.entity_id, old.payload, old.payload_hash,
    old.affected_product_ids, old.stock_basis, old.created_at
  ) then
    raise exception 'stock_operation_receipt_payload_immutable' using errcode = '55000';
  end if;

  -- A receipt is writable exactly once: queued -> one terminal state.
  -- No queued->queued edits and no terminal result/error rewrites are allowed.
  if old.status <> 'queued' then
    raise exception 'stock_operation_receipt_terminal_immutable' using errcode = '55000';
  end if;

  if new.status not in ('applied','conflict','rejected','blocked') then
    raise exception 'invalid_stock_operation_receipt_transition' using errcode = '55000';
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function private.guard_stock_operation_receipt_mutation()
  from public, anon, authenticated;

create trigger stock_operation_receipts_guard_mutation
before update or delete on public.stock_operation_receipts
for each row execute function private.guard_stock_operation_receipt_mutation();
