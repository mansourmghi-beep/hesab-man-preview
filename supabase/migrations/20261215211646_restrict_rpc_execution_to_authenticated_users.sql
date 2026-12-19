
revoke execute on function public.allocate_invoice_number(uuid,text,integer) from public,anon;
revoke execute on function public.post_invoice(uuid) from public,anon;
revoke execute on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) from public,anon;
grant execute on function public.allocate_invoice_number(uuid,text,integer) to authenticated;
grant execute on function public.post_invoice(uuid) to authenticated;
grant execute on function public.record_invoice_payment(uuid,text,text,bigint,timestamptz,boolean,text,text) to authenticated;
