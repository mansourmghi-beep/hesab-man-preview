
alter function private.post_invoice_core(uuid) security definer;
alter function private.record_invoice_payment_core(uuid,text,text,bigint,timestamptz,boolean,text,text) security definer;
