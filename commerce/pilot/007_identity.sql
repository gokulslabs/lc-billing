-- The pilot has no independent Atelier sessions or credentials.
revoke all on staff_users,staff_sessions from lc_pilot_api;
grant select(id,email) on staff_users to lc_pilot_api;

-- Fail closed if an order or aftercare write ever bypasses the accompanying
-- balance update. This also covers partial cancellation and exchange parcels.
create function check_claim() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  if not exists(select 1 from reconciliation r join shelf s on s.sku_id=r.sku_id
    where s.item_id=new.item_id and (r.on_hand,r.reserved,r.allocated)=(r.physical,r.held,r.picked)) then
    raise sqlstate 'PT409' using message='Physical order and shelf commitments do not agree.';
  end if;
  return null;
end $$;
revoke all on function check_claim() from public;
create constraint trigger claim_balance after insert or update of state on claims
  deferrable initially deferred for each row execute function check_claim();
