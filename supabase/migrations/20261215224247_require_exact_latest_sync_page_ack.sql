
do $migration$
declare
 v_def text;
 v_old text := $old$if not found or p_last_revision>v_delivered then
  raise exception 'cannot_acknowledge_revision_not_delivered';
 end if;$old$;
 v_new text := $new$if not found or p_last_revision<>v_delivered then
  raise exception 'ack_must_match_latest_delivered_page';
 end if;$new$;
begin
 v_def:=pg_get_functiondef('private.ack_device_sync_core(uuid,uuid,bigint)'::regprocedure);
 if position(v_old in v_def)=0 then raise exception 'expected ack validation fragment not found'; end if;
 execute replace(v_def,v_old,v_new);
end;
$migration$;
