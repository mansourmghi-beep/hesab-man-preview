
do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.receive_sync_batch_core(uuid,uuid,jsonb)'::regprocedure);
 oldf:=$a$if v_existing is not null then v_received:=v_received+1; continue; end if;$a$;
 newf:=$b$if v_existing is not null then
      if v_table='stock_commands' and not exists(
        select 1 from public.sync_inbox si
        where si.id=v_existing and si.entity_table=v_table
          and si.entity_id=v_id and si.operation=v_op
          and si.base_revision=v_base and si.payload=v_change->'payload'
      ) then raise exception 'idempotency_payload_mismatch'; end if;
      v_received:=v_received+1; continue;
    end if;$b$;
 if position(oldf in d)=0 then raise exception 'idempotency branch missing'; end if;
 execute replace(d,oldf,newf);
end;
$migration$;
