
create extension if not exists pgcrypto;

create schema if not exists private;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  currency_code text not null default 'IRR' check (currency_code = 'IRR'),
  currency_display text not null default 'TOMAN' check (currency_display = 'TOMAN'),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  timezone text not null default 'Asia/Tehran',
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.store_members (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role text not null check (role in ('owner','admin','manager','cashier','viewer')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, user_id)
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  device_label text,
  platform text check (platform in ('ios','android','windows','macos','web','other')),
  last_seen_at timestamptz,
  last_sync_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id)
);

create table public.product_categories (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, name),
  unique (store_id, id)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  category_id uuid,
  name text not null,
  sku text,
  barcode text,
  description text,
  unit_name text not null default 'عدد',
  purchase_price_toman bigint not null default 0 check (purchase_price_toman >= 0),
  sale_price_toman bigint not null default 0 check (sale_price_toman >= 0),
  photo_path text,
  is_active boolean not null default true,
  revision bigint not null default 1 check (revision > 0),
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, category_id) references public.product_categories(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);

create unique index products_store_barcode_unique on public.products(store_id, barcode) where barcode is not null and deleted_at is null;
create unique index products_store_sku_unique on public.products(store_id, sku) where sku is not null and deleted_at is null;
create unique index products_idempotency_unique on public.products(store_id, idempotency_key) where idempotency_key is not null;

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  product_id uuid not null,
  movement_type text not null check (movement_type in ('opening','purchase','sale','purchase_return','sale_return','adjustment_in','adjustment_out','transfer_in','transfer_out','reversal')),
  quantity_delta numeric(18,3) not null check (quantity_delta <> 0),
  unit_cost_toman bigint check (unit_cost_toman is null or unit_cost_toman >= 0),
  source_type text,
  source_id uuid,
  occurred_at timestamptz not null default now(),
  device_id uuid,
  idempotency_key uuid,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, product_id) references public.products(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  unique (store_id, id)
);
create unique index stock_movements_idempotency_unique on public.stock_movements(store_id, idempotency_key) where idempotency_key is not null;
create index stock_movements_product_date_idx on public.stock_movements(store_id, product_id, occurred_at);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  name text not null,
  phone text,
  address text,
  notes text,
  revision bigint not null default 1,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);
create unique index suppliers_idempotency_unique on public.suppliers(store_id, idempotency_key) where idempotency_key is not null;

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  invoice_kind text not null check (invoice_kind in ('sale','purchase','sale_return','purchase_return')),
  internal_number text,
  external_number text,
  original_invoice_id uuid,
  supplier_id uuid,
  counterparty_name_snapshot text,
  counterparty_phone_snapshot text,
  issued_at timestamptz not null default now(),
  due_at timestamptz,
  subtotal_toman bigint not null default 0 check (subtotal_toman >= 0),
  discount_toman bigint not null default 0 check (discount_toman >= 0),
  total_toman bigint not null default 0 check (total_toman >= 0),
  notes text,
  status text not null default 'draft' check (status in ('draft','posted','partially_paid','settled','cancelled')),
  revision bigint not null default 1,
  device_id uuid,
  idempotency_key uuid,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, original_invoice_id) references public.invoices(store_id, id),
  foreign key (store_id, supplier_id) references public.suppliers(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  check (discount_toman <= subtotal_toman)
);
create unique index invoices_number_unique on public.invoices(store_id, invoice_kind, internal_number) where internal_number is not null and deleted_at is null;
create unique index invoices_idempotency_unique on public.invoices(store_id, idempotency_key) where idempotency_key is not null;
create index invoices_store_date_idx on public.invoices(store_id, issued_at desc);

create table public.invoice_sequences (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  invoice_kind text not null check (invoice_kind in ('sale','purchase','sale_return','purchase_return')),
  sequence_year integer not null,
  last_number bigint not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default now(),
  unique (store_id, invoice_kind, sequence_year)
);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  invoice_id uuid not null,
  product_id uuid,
  product_name_snapshot text not null,
  sku_snapshot text,
  quantity numeric(18,3) not null check (quantity > 0),
  unit_name_snapshot text not null default 'عدد',
  unit_price_toman bigint not null check (unit_price_toman >= 0),
  unit_cost_toman bigint check (unit_cost_toman is null or unit_cost_toman >= 0),
  line_discount_toman bigint not null default 0 check (line_discount_toman >= 0),
  line_total_toman bigint not null check (line_total_toman >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, invoice_id) references public.invoices(store_id, id) on delete restrict,
  foreign key (store_id, product_id) references public.products(store_id, id),
  unique (store_id, id)
);
create index invoice_items_invoice_idx on public.invoice_items(store_id, invoice_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  payment_kind text not null check (payment_kind in ('receipt','supplier_payment','refund_out','refund_in','debt_collection','expense_payment','staff_payment','reversal')),
  method text not null check (method in ('cash','card','transfer','credit','cheque','other')),
  amount_toman bigint not null check (amount_toman > 0),
  paid_at timestamptz not null default now(),
  is_cleared boolean not null default true,
  reference_number text,
  counterparty_name_snapshot text,
  notes text,
  device_id uuid,
  idempotency_key uuid,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);
create unique index payments_idempotency_unique on public.payments(store_id, idempotency_key) where idempotency_key is not null;
create index payments_store_date_idx on public.payments(store_id, paid_at desc);

create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  payment_id uuid not null,
  invoice_id uuid not null,
  amount_toman bigint not null check (amount_toman > 0),
  created_at timestamptz not null default now(),
  foreign key (store_id, payment_id) references public.payments(store_id, id) on delete restrict,
  foreign key (store_id, invoice_id) references public.invoices(store_id, id) on delete restrict,
  unique (payment_id, invoice_id)
);

create table public.checks (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  payment_id uuid,
  invoice_id uuid,
  check_direction text not null check (check_direction in ('received','issued')),
  serial_number text,
  bank_name text,
  branch_name text,
  amount_toman bigint not null check (amount_toman > 0),
  due_date date not null,
  status text not null default 'pending' check (status in ('pending','cleared','bounced','returned','cancelled')),
  cleared_at timestamptz,
  notes text,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, payment_id) references public.payments(store_id, id),
  foreign key (store_id, invoice_id) references public.invoices(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  unique (store_id, id)
);
create unique index checks_idempotency_unique on public.checks(store_id, idempotency_key) where idempotency_key is not null;

create table public.store_expenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  title text not null,
  category text,
  amount_toman bigint not null check (amount_toman > 0),
  incurred_at timestamptz not null default now(),
  payment_id uuid,
  notes text,
  revision bigint not null default 1,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, payment_id) references public.payments(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  unique (store_id, id)
);
create unique index store_expenses_idempotency_unique on public.store_expenses(store_id, idempotency_key) where idempotency_key is not null;

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  name text not null,
  phone text,
  role_title text,
  is_active boolean not null default true,
  revision bigint not null default 1,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);
create unique index staff_idempotency_unique on public.staff(store_id, idempotency_key) where idempotency_key is not null;

create table public.staff_transactions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  staff_id uuid not null,
  entry_type text not null check (entry_type in ('earning','payment','adjustment')),
  amount_toman bigint not null check (amount_toman > 0),
  occurred_at timestamptz not null default now(),
  note text,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, staff_id) references public.staff(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  unique (store_id, id)
);
create unique index staff_transactions_idempotency_unique on public.staff_transactions(store_id, idempotency_key) where idempotency_key is not null;

create table public.staff_personal_expenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  staff_id uuid,
  staff_name_snapshot text not null,
  title text not null,
  amount_toman bigint not null check (amount_toman > 0),
  occurred_at timestamptz not null default now(),
  notes text,
  device_id uuid,
  idempotency_key uuid,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (store_id, staff_id) references public.staff(store_id, id),
  foreign key (store_id, device_id) references public.devices(store_id, id),
  unique (store_id, id)
);
create unique index staff_personal_expenses_idempotency_unique on public.staff_personal_expenses(store_id, idempotency_key) where idempotency_key is not null;

create table public.store_settings (
  store_id uuid primary key references public.stores(id) on delete restrict,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.sync_changes (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  entity_table text not null,
  entity_id uuid not null,
  operation text not null check (operation in ('insert','update','delete','reversal')),
  revision bigint not null,
  device_id uuid,
  actor_user_id uuid references auth.users(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (store_id, entity_table, entity_id, revision),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);
create index sync_changes_store_created_idx on public.sync_changes(store_id, created_at);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete restrict,
  actor_user_id uuid references auth.users(id) on delete set null,
  device_id uuid,
  action text not null,
  entity_table text,
  entity_id uuid,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now(),
  foreign key (store_id, device_id) references public.devices(store_id, id)
);
create index audit_logs_store_created_idx on public.audit_logs(store_id, created_at desc);

create or replace function private.is_store_member(p_store_id uuid)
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
  );
$$;

revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
revoke all on function private.is_store_member(uuid) from public, anon;
grant execute on function private.is_store_member(uuid) to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'stores','store_members','devices','product_categories','products',
    'stock_movements','suppliers','invoices','invoice_sequences','invoice_items',
    'payments','payment_allocations','checks','store_expenses','staff',
    'staff_transactions','staff_personal_expenses','store_settings','sync_changes','audit_logs'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

create policy stores_select_member on public.stores
for select to authenticated
using (owner_user_id = (select auth.uid()) or private.is_store_member(id));

create policy stores_insert_owner on public.stores
for insert to authenticated
with check (owner_user_id = (select auth.uid()));

create policy stores_update_owner on public.stores
for update to authenticated
using (owner_user_id = (select auth.uid()))
with check (owner_user_id = (select auth.uid()));

create policy store_members_select_self on public.store_members
for select to authenticated
using (user_id = (select auth.uid()));

create policy store_members_insert_owner on public.store_members
for insert to authenticated
with check (
  user_id = (select auth.uid())
  and exists (select 1 from public.stores s where s.id = store_id and s.owner_user_id = (select auth.uid()))
);

create policy store_members_update_owner on public.store_members
for update to authenticated
using (exists (select 1 from public.stores s where s.id = store_id and s.owner_user_id = (select auth.uid())))
with check (exists (select 1 from public.stores s where s.id = store_id and s.owner_user_id = (select auth.uid())));

create policy store_members_delete_owner on public.store_members
for delete to authenticated
using (exists (select 1 from public.stores s where s.id = store_id and s.owner_user_id = (select auth.uid())));

do $$
declare
  t text;
begin
  foreach t in array array[
    'devices','product_categories','products','stock_movements','suppliers','invoices',
    'invoice_sequences','invoice_items','payments','payment_allocations','checks',
    'store_expenses','staff','staff_transactions','staff_personal_expenses',
    'store_settings','sync_changes','audit_logs'
  ]
  loop
    execute format('create policy %I on public.%I for all to authenticated using (private.is_store_member(store_id)) with check (private.is_store_member(store_id))', t || '_store_member_all', t);
  end loop;
end $$;

create trigger stores_set_updated_at before update on public.stores
for each row execute function private.set_updated_at();
create trigger store_members_set_updated_at before update on public.store_members
for each row execute function private.set_updated_at();
create trigger devices_set_updated_at before update on public.devices
for each row execute function private.set_updated_at();
create trigger product_categories_set_updated_at before update on public.product_categories
for each row execute function private.set_updated_at();
create trigger products_set_updated_at before update on public.products
for each row execute function private.set_updated_at();
create trigger suppliers_set_updated_at before update on public.suppliers
for each row execute function private.set_updated_at();
create trigger invoices_set_updated_at before update on public.invoices
for each row execute function private.set_updated_at();
create trigger invoice_items_set_updated_at before update on public.invoice_items
for each row execute function private.set_updated_at();
create trigger payments_set_updated_at before update on public.payments
for each row execute function private.set_updated_at();
create trigger checks_set_updated_at before update on public.checks
for each row execute function private.set_updated_at();
create trigger store_expenses_set_updated_at before update on public.store_expenses
for each row execute function private.set_updated_at();
create trigger staff_set_updated_at before update on public.staff
for each row execute function private.set_updated_at();
create trigger store_settings_set_updated_at before update on public.store_settings
for each row execute function private.set_updated_at();
