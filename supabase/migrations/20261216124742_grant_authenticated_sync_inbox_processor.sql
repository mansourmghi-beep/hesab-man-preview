-- Allow the authenticated public RPC wrapper to invoke its protected SECURITY DEFINER core.
-- The core still enforces auth.uid() and owner/admin/manager store membership.
grant execute on function private.process_sync_inbox_batch_core(uuid, integer) to authenticated;