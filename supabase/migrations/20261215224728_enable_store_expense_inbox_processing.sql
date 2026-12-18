
do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.process_sync_inbox_core(uuid)'::regprocedure);
 oldf:=$oldf$if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands') then$oldf$;
 newf:=$newf$if v_inbox.entity_table not in ('products','suppliers','staff','stock_commands','store_expenses') then$newf$;
 if position(oldf in d)=0 then raise exception 'processor allowlist fragment missing'; end if;
 execute replace(d,oldf,newf);
end;
$migration$;
