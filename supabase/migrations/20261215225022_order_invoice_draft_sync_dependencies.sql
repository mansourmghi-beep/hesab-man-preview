
do $migration$
declare d text; oldf text; newf text;
begin
 d:=pg_get_functiondef('private.process_sync_inbox_batch_core(uuid,integer)'::regprocedure);
 oldf:=$oldf$  order by received_at,id$oldf$;
 newf:=$newf$  order by
   case
    when operation='delete' and entity_table='invoice_items' then 0
    when operation='delete' and entity_table='invoices' then 1
    when operation<>'delete' and entity_table='invoices' then 0
    when operation<>'delete' and entity_table='invoice_items' then 1
    else 2
   end,
   received_at,id$newf$;
 if position(oldf in d)=0 then raise exception 'batch order clause not found'; end if;
 execute replace(d,oldf,newf);
end;
$migration$;
