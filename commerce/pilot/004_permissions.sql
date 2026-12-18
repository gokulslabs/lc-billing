-- POS roles execute their original RPCs. The web runtime gets no direct
-- write privileges on the retail schema, the physical permit or the mappings.
revoke all on all functions in schema commerce from public,anon,authenticated,service_role;
revoke all on all tables in schema commerce from public,anon,authenticated,service_role;
grant usage on schema commerce to lc_pilot_api;
grant select,insert,update,delete on all tables in schema commerce to lc_pilot_api;
grant usage,select on all sequences in schema commerce to lc_pilot_api;
revoke all on physical_writes,operators,migrations,staff_factors,staff_challenges from lc_pilot_api;
revoke insert,update,delete on shelf,stock_locations,staff_users,staff_sessions,billing_catalog,eligible_pieces,reconciliation from lc_pilot_api;
revoke delete on stock_balances from lc_pilot_api;
revoke update,delete on listings from lc_pilot_api;
revoke insert,update,delete on claims from lc_pilot_api;
grant update(scanned_by,scanned_at,case_id,disposition,inspected_by) on claims to lc_pilot_api;
grant execute on function billing_actor(uuid),enroll_piece(uuid,uuid,text,uuid),eligible(public.inventory_items) to lc_pilot_api;
