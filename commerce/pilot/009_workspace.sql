-- The online team is a subset of active Billing staff. No additional credentials.
create function online_team_members() returns table(id uuid,full_name text,permission staff_role)
language sql stable security definer set search_path=pg_catalog,commerce,pg_temp as $$

  select e.id,e.full_name,o.permission from public.employees e
  left join operators o on o.user_id=e.id
  where e.archived_at is null and public.has_role(e.id,'staff')
    and not public.has_role(e.id,'master') and not public.has_role(e.id,'admin');
$$;
create view online_team as select * from online_team_members();
revoke all on function online_team_members() from public;
grant execute on function online_team_members() to lc_pilot_api;
create function set_online_access(actor uuid, employee uuid, level staff_role)
returns void language plpgsql security definer set search_path=pg_catalog,commerce,pg_temp as $$
declare previous staff_role;
begin
  if not exists(select 1 from billing_actor(actor) a where a.role='admin') or
    not exists(select 1 from online_team where id=employee) or level='admin'
    then raise sqlstate 'PT409' using message='Choose an active Billing staff account.'; end if;
  select permission into previous from operators where user_id=employee for update;
  if level is null then delete from operators where user_id=employee;
  else insert into operators values(employee,level) on conflict(user_id) do update set permission=excluded.permission; end if;
  if previous is distinct from level then
    insert into catalog_audit(actor_id,action,entity_id,before,after) values
      (actor,'billing.access',employee,jsonb_build_object('permission',previous),jsonb_build_object('permission',level));
  end if;
end $$;
revoke all on function set_online_access(uuid,uuid,staff_role) from public;
grant execute on function set_online_access(uuid,uuid,staff_role) to lc_pilot_api;
-- Show actual pending retail labels without exposing acquisition costs.
create view shelf_review as
  select i.id,p.code,p.name,i.inventory_no,
    case when p.unit <> 'NO' then 'Measured stock · POS only'
         when i.quantity <> 1 or i.received_quantity <> 1
           then 'Shared or partial label · POS only'
         when i.cost is null or i.cost<0 then 'Verify purchase cost'
         when not eligible(i) then 'Review label, receipt or sale history'
         else 'Ready to map' end as reason
  from public.inventory_items i join public.products p on p.id=i.product_id
  where i.status='available' and i.quantity>0 and not exists(select 1 from shelf s where s.item_id=i.id);
grant select on online_team,shelf_review to lc_pilot_api;

-- Cashiers get a useful response at scan time. The billing_guard trigger still
-- decides a race that starts after this preview.
create function public.shop_preview_counted_piece(p_inventory_no text)
returns jsonb language sql stable security definer set search_path=pg_catalog,commerce,pg_temp as $$
  select case when exists(
    select 1 from shelf s join claims c on c.item_id=s.item_id
    where s.barcode=upper(btrim(p_inventory_no)) and c.state in ('reserved','allocated')
  ) then jsonb_build_object('onlineReserved',true)
    else public.shop_preview_inventory_item(p_inventory_no) end
$$;
revoke all on function public.shop_preview_counted_piece(text) from public, anon, authenticated;
grant execute on function public.shop_preview_counted_piece(text) to service_role;

-- Display the Billing employee on payment entries, without copying credentials.
create view ledger_staff as
  select distinct s.id, e.full_name from staff_users s join public.employees e on e.id=s.id
  join payment_entries a on a.staff_id=s.id;
grant select on ledger_staff to lc_pilot_api;
