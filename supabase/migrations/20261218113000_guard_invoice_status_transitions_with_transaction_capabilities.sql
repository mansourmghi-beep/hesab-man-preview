-- Replace caller-settable GUC transition bypasses with one-use, transaction-scoped
-- capabilities minted only inside the trusted financial cores.
create table private.invoice_transition_capabilities (
  transaction_id bigint not null,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  purpose text not null check (purpose in ('invoice_post','invoice_cancel','invoice_settlement')),
  created_at timestamptz not null default now(),
  primary key (transaction_id, invoice_id, purpose)
);

revoke all on table private.invoice_transition_capabilities from public, anon, authenticated, service_role;

-- Patch the existing trusted cores without copying their full financial logic.
-- Every replacement is fail-closed: migration aborts if the expected source marker
-- is absent or ambiguous.
do $migration$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  v_old := $old$
  update public.invoices
  set status='posted',updated_at=now(),revision=revision+1
  where id=p_invoice_id;
$old$;
  v_new := $new$
  insert into private.invoice_transition_capabilities(transaction_id,invoice_id,purpose)
  values(txid_current(),p_invoice_id,'invoice_post');
  update public.invoices
  set status='posted',updated_at=now(),revision=revision+1
  where id=p_invoice_id;
$new$;
  v_def := pg_get_functiondef('private.post_invoice_core(uuid)'::regprocedure);
  if position(v_old in v_def)=0 or length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'invoice_post_core_patch_marker_missing_or_ambiguous';
  end if;
  execute replace(v_def,v_old,v_new);

  v_old := $old$  perform set_config('app.allow_invoice_cancel','on',true);$old$;
  v_new := $new$
  insert into private.invoice_transition_capabilities(transaction_id,invoice_id,purpose)
  values(txid_current(),p_invoice_id,'invoice_cancel');$new$;
  v_def := pg_get_functiondef('private.cancel_unpaid_posted_invoice_core(uuid,text)'::regprocedure);
  if position(v_old in v_def)=0 or length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'invoice_cancel_core_patch_marker_missing_or_ambiguous';
  end if;
  execute replace(v_def,v_old,v_new);

  v_old := $old$  perform set_config('app.allow_invoice_settlement','on',true);$old$;
  v_new := $new$
  insert into private.invoice_transition_capabilities(transaction_id,invoice_id,purpose)
  values(txid_current(),p_invoice_id,'invoice_settlement');$new$;

  v_def := pg_get_functiondef('private.record_invoice_payment_core(uuid,text,text,bigint,timestamptz,boolean,text,text)'::regprocedure);
  if position(v_old in v_def)=0 or length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'invoice_payment_core_patch_marker_missing_or_ambiguous';
  end if;
  execute replace(v_def,v_old,v_new);

  v_def := pg_get_functiondef('private.recalculate_invoice_settlement(uuid)'::regprocedure);
  if position(v_old in v_def)=0 or length(v_def)-length(replace(v_def,v_old,'')) <> length(v_old) then
    raise exception 'invoice_settlement_recalc_patch_marker_missing_or_ambiguous';
  end if;
  execute replace(v_def,v_old,v_new);
end;
$migration$;

-- The trigger consumes exactly one matching capability. A custom GUC set by an
-- authenticated caller is no longer sufficient to change a posted invoice.
create or replace function private.guard_invoice_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purpose text;
begin
  if tg_op='INSERT' then
    if new.status <> 'draft' then
      raise exception 'invoice_must_start_as_draft' using errcode='42501';
    end if;
    return new;
  end if;

  if tg_op='DELETE' then
    if old.status <> 'draft' then
      raise exception 'posted_invoice_is_immutable_use_reversal' using errcode='42501';
    end if;
    return old;
  end if;

  if old.status='draft' and new.status='draft' then
    return new;
  end if;

  if old.status='draft' and new.status='posted' then
    v_purpose := 'invoice_post';
  elsif old.status in ('posted','partially_paid','settled') and new.status='cancelled' then
    v_purpose := 'invoice_cancel';
  elsif old.status in ('posted','partially_paid','settled')
        and new.status in ('posted','partially_paid','settled') then
    v_purpose := 'invoice_settlement';
  else
    raise exception 'invalid_invoice_status_transition' using errcode='42501';
  end if;

  if (to_jsonb(new) - 'status' - 'updated_at' - 'revision')
     is distinct from
     (to_jsonb(old) - 'status' - 'updated_at' - 'revision') then
    raise exception 'invoice_status_transition_must_not_mutate_invoice_fields' using errcode='42501';
  end if;

  delete from private.invoice_transition_capabilities
  where transaction_id=txid_current()
    and invoice_id=old.id
    and purpose=v_purpose;

  if not found then
    raise exception 'invoice_status_transition_requires_trusted_core' using errcode='42501';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_invoice_mutation() from public, anon, authenticated;
