
do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure);
 oldf:=$oldf$  w public.staff%rowtype;
  v_stock_result jsonb;$oldf$;
 newf:=$newf$  w public.staff%rowtype;
  e public.store_expenses%rowtype;
  v_stock_result jsonb;$newf$;
 if position(oldf in d)=0 then raise exception 'expense declaration insertion point missing'; end if;
 d:=replace(d,oldf,newf);

 oldf:=$oldf$  elsif v_inbox.entity_table = 'staff' then$oldf$;
 newf:=$newf$  elsif v_inbox.entity_table = 'store_expenses' then
    if v_inbox.payload - array['id','store_id','title','category','amount_toman','incurred_at','notes']::text[] <> '{}'::jsonb
       or not (v_inbox.payload ?& array['id','store_id','title','category','amount_toman','incurred_at','notes']) then
      raise exception 'expense payload must contain only complete expense fields; payment links are created through payment RPC' using errcode='22023';
    end if;
    select * into e from jsonb_populate_record(null::public.store_expenses,v_inbox.payload);
    if e.title is null or btrim(e.title)=''
       or e.amount_toman is null or e.amount_toman<=0
       or e.incurred_at is null then
      raise exception 'invalid expense fields' using errcode='22023';
    end if;
    select revision,to_jsonb(t) into v_current_revision,v_server_payload
    from public.store_expenses t
    where id=v_inbox.entity_id and store_id=v_inbox.store_id and deleted_at is null
    for update;
    if v_inbox.operation='insert' then
      if v_current_revision is null then
        insert into public.store_expenses(id,store_id,title,category,amount_toman,incurred_at,payment_id,notes,
          revision,device_id,idempotency_key,created_at,updated_at)
        values(e.id,e.store_id,e.title,e.category,e.amount_toman,e.incurred_at,null,e.notes,
          1,v_inbox.device_id,v_inbox.idempotency_key,now(),now());
      end if;
    elsif v_inbox.operation='update' then
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        if exists(select 1 from public.store_expenses x where x.id=v_inbox.entity_id and x.payment_id is not null) then
          raise exception 'linked_expense_requires_payment_workflow' using errcode='55000';
        end if;
        update public.store_expenses set title=e.title,category=e.category,amount_toman=e.amount_toman,
          incurred_at=e.incurred_at,notes=e.notes,revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    else
      if v_current_revision is not null and v_current_revision=v_inbox.base_revision then
        if exists(select 1 from public.store_expenses x where x.id=v_inbox.entity_id and x.payment_id is not null) then
          raise exception 'linked_expense_requires_payment_workflow' using errcode='55000';
        end if;
        update public.store_expenses set deleted_at=now(),revision=revision+1,device_id=v_inbox.device_id,updated_at=now()
        where id=v_inbox.entity_id and store_id=v_inbox.store_id;
      end if;
    end if;

  elsif v_inbox.entity_table = 'staff' then$newf$;
 if position(oldf in d)=0 then raise exception 'expense branch insertion point missing'; end if;
 d:=replace(d,oldf,newf);
 execute d;
end;
$migration$;
