begin;

-- A Master remains restricted even if an older Staff role is also present.
create or replace function public.shop_can_read_module(p_user uuid, p_module text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_user, 'admin') or case
    when public.has_role(p_user, 'master') then
      p_module = 'stitching' and exists (
        select 1 from public.staff_module_access a
        where a.user_id = p_user and a.master_id is not null
      )
    else public.has_role(p_user, 'staff') and (
      not exists (select 1 from public.staff_module_access a where a.user_id = p_user)
      or exists (
        select 1 from public.staff_module_access a
        where a.user_id = p_user and p_module = any(a.module_keys)
      )
    )
  end;
$$;

-- Masters receive assigned work through the API, which omits financial fields.
-- Prevent direct table reads from exposing amounts or billing references.
create policy master_orders_api_only on public.stitching_orders
  as restrictive for select to authenticated
  using (not public.has_role(auth.uid(), 'master') or public.has_role(auth.uid(), 'admin'));
create policy master_measurements_api_only on public.stitching_order_measurements
  as restrictive for select to authenticated
  using (not public.has_role(auth.uid(), 'master') or public.has_role(auth.uid(), 'admin'));

notify pgrst, 'reload schema';
commit;
