-- Permit authenticated clients to invoke the public pull/ack RPC wrappers.
-- Both SECURITY DEFINER core functions independently enforce auth.uid(),
-- device ownership, and store membership before reading or acknowledging changes.
grant execute on function private.pull_device_sync_page_core(uuid, uuid, bigint, integer) to authenticated;
grant execute on function private.ack_device_sync_core(uuid, uuid, bigint) to authenticated;