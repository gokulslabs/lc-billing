-- Hold the authoritative grant during invoice issuance and ledger writes.
create function lock_finance_admin(actor uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,commerce,pg_temp as $$
begin
  perform 1 from public.user_roles r where r.user_id=actor and r.role='admin'
    and r.login_enabled for share;
  if not found then return false; end if;
  return exists(select 1 from billing_actor(actor) a where a.role='admin');
end $$;
revoke all on function lock_finance_admin(uuid) from public;
grant execute on function lock_finance_admin(uuid) to lc_pilot_api;
