-- Ensure the audited dashboard RPC is volatile because it appends a read audit event.
alter function public.platform_get_workspace_director_dashboard(uuid) volatile;
