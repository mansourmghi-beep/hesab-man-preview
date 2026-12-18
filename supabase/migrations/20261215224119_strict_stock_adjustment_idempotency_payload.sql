
do $migration$
declare
 v_def text;
 v_old text := $old$or abs(v_existing.quantity_delta)<>p_quantity then raise exception 'idempotency_key_payload_mismatch'; end if;$old$;
 v_new text := $new$or abs(v_existing.quantity_delta)<>p_quantity
    or v_existing.unit_cost_toman is distinct from (case when p_direction='out' then v_existing.unit_cost_toman else p_unit_cost_toman end)
    or v_existing.notes is distinct from btrim(p_notes)
   then raise exception 'idempotency_key_payload_mismatch'; end if;$new$;
begin
 v_def:=pg_get_functiondef('private.adjust_stock_core(uuid,uuid,text,numeric,bigint,uuid,uuid,text)'::regprocedure);
 if position(v_old in v_def)=0 then raise exception 'expected idempotency validation fragment not found'; end if;
 v_def:=replace(v_def,v_old,v_new);
 execute v_def;
end;
$migration$;
