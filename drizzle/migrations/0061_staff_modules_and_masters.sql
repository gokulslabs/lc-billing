begin;
alter type public.app_role add value if not exists 'master';
commit;

begin;

create table public.tailoring_masters (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  legacy_employee_id uuid unique references public.employees(id) on delete set null
);
insert into public.tailoring_masters(name) values ('Adil'), ('Imran');

-- Keep existing assignments available in order history.
do $$
declare employee record;
begin
  for employee in select e.id, e.full_name from public.employees e
    where exists (select 1 from public.stitching_orders s where s.tailor_id = e.id)
    order by e.id
  loop
    if exists (select 1 from public.tailoring_masters where name = employee.full_name and legacy_employee_id is null) then
      update public.tailoring_masters set legacy_employee_id = employee.id where name = employee.full_name;
    else
      insert into public.tailoring_masters(name, active, legacy_employee_id)
      values (case when exists (select 1 from public.tailoring_masters where name = employee.full_name)
        then employee.full_name || ' · ' || employee.id::text else employee.full_name end, false, employee.id);
    end if;
  end loop;
end;
$$;

alter table public.stitching_orders add column master_id uuid references public.tailoring_masters(id);
create index stitching_orders_master_idx on public.stitching_orders(master_id) where master_id is not null;
update public.stitching_orders s set master_id = m.id
from public.tailoring_masters m
where s.tailor_id = m.legacy_employee_id and not s.customer_record;

create table public.staff_module_access (
  user_id uuid primary key references public.employees(id) on delete cascade,
  module_keys text[] not null default '{}',
  master_id uuid unique references public.tailoring_masters(id),
  check (module_keys <@ array['dashboard','sales','customers','stitching','expenses','products',
    'inventory','settings','stock-verification','reports','attendance','employees','whatsapp']::text[]),
  check (master_id is null or module_keys = array['stitching']::text[])
);
alter table public.tailoring_masters enable row level security;
alter table public.staff_module_access enable row level security;
revoke all on public.tailoring_masters, public.staff_module_access from public, anon, authenticated;
grant all on public.tailoring_masters, public.staff_module_access to service_role;

create function public.shop_can_read_module(p_user uuid, p_module text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_user, 'admin') or (
    public.has_role(p_user, 'staff') and (
      not exists (select 1 from public.staff_module_access a where a.user_id = p_user)
      or exists (
        select 1 from public.staff_module_access a where a.user_id = p_user
          and p_module = any(a.module_keys)
      )
    )
  ) or (
    public.has_role(p_user, 'master') and p_module = 'stitching' and exists (
      select 1 from public.staff_module_access a where a.user_id = p_user and a.master_id is not null
    )
  );
$$;

create function public.shop_can_read_tailoring(p_user uuid, p_order uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.shop_can_read_module(p_user, 'stitching') and (
    public.has_role(p_user, 'admin')
    or not exists (select 1 from public.staff_module_access a where a.user_id = p_user and a.master_id is not null)
    or exists (
      select 1 from public.staff_module_access a join public.stitching_orders s on s.master_id = a.master_id
      where a.user_id = p_user and s.id = p_order and not s.customer_record
    )
  );
$$;

-- Apply an additional restriction to the existing shop read policies.
do $$
declare t record; module_name text; predicate text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
      and c.relname not in ('profiles','user_roles','tailoring_masters','staff_module_access')
  loop
    module_name := case
      when t.relname in ('stitching_orders','stitching_order_measurements','stitching_products',
        'stitching_processes','stitching_measurement_fields') then 'stitching'
      when t.relname in ('customers','customer_measurement_profiles','customer_accounts','customer_account_transactions') then 'customers'
      when t.relname in ('invoices','invoice_lines','payments','invoice_item_returns') then 'sales'
      when t.relname in ('products','product_groups') then 'products'
      when t.relname in ('inventory_items','shop_stock_receipts','stock_count_rounds','stock_check_days',
        'barcode_exposure','barcode_reviews','inventory_number_counter','inventory_number_reservations',
        'legacy_purchase_receipts') then 'inventory'
      when t.relname = 'expense_records' then 'expenses'
      when t.relname = 'staff_attendance' then 'attendance'
      when t.relname = 'whatsapp_campaigns' then 'whatsapp'
      when t.relname = 'employees' then 'employees'
      else null end;
    predicate := format('public.shop_can_read_module(auth.uid(), %L)', module_name);
    if t.relname = 'stitching_orders' then
      predicate := predicate || ' and public.shop_can_read_tailoring(auth.uid(), id)';
    elsif t.relname = 'stitching_order_measurements' then
      predicate := predicate || ' and public.shop_can_read_tailoring(auth.uid(), order_id)';
    end if;
    execute format('create policy staff_module_restriction on public.%I as restrictive for all to authenticated using (%s) with check (%s)',
      t.relname, predicate, predicate);
  end loop;
end;
$$;

-- Masters have their own role. Existing shop policies generally grant reads to staff.
create policy master_read_orders on public.stitching_orders for select to authenticated
  using (public.has_role(auth.uid(), 'master') and public.shop_can_read_tailoring(auth.uid(), id));
create policy master_read_measurements on public.stitching_order_measurements for select to authenticated
  using (public.has_role(auth.uid(), 'master') and public.shop_can_read_tailoring(auth.uid(), order_id));
create policy master_read_garments on public.stitching_products for select to authenticated
  using (public.has_role(auth.uid(), 'master'));
create policy master_read_processes on public.stitching_processes for select to authenticated
  using (public.has_role(auth.uid(), 'master'));
create policy master_read_fields on public.stitching_measurement_fields for select to authenticated
  using (public.has_role(auth.uid(), 'master'));

create function public.shop_set_staff_modules(p_actor uuid, p_user uuid, p_modules text[], p_master uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if not public.has_role(p_actor, 'admin') or public.has_role(p_user, 'admin') then
    raise sqlstate 'PT409' using message = 'Only administrators can set access for non-admin accounts.';
  end if;
  if not (public.has_role(p_user, 'staff') or public.has_role(p_user, 'master')) or not exists (
    select 1 from public.employees where id = p_user and archived_at is null
  ) then
    raise sqlstate 'PT409' using message = 'Choose an active staff account.';
  end if;
  if public.has_role(p_user, 'master') and p_master is null then
    raise sqlstate 'PT409' using message = 'Link this account to a master.';
  end if;
  if public.has_role(p_user, 'staff') and p_master is not null then
    raise sqlstate 'PT409' using message = 'Change the account role to Master before linking a master.';
  end if;
  if p_master is not null and not exists (select 1 from public.tailoring_masters where id = p_master and active) then
    raise sqlstate 'PT409' using message = 'Choose an active master.';
  end if;
  insert into public.staff_module_access(user_id, module_keys, master_id)
  values (p_user, case when p_master is null then p_modules else array['stitching'] end, p_master)
  on conflict (user_id) do update set module_keys = excluded.module_keys, master_id = excluded.master_id;
end;
$$;

create function public.shop_save_tailoring_with_master(p_id uuid, p_order jsonb, p_measurements jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare saved_id uuid; selected_master uuid; legacy_id uuid;
begin
  if p_order ? 'master_id' then
    selected_master := (p_order ->> 'master_id')::uuid;
    if selected_master is not null then
      select legacy_employee_id into legacy_id from public.tailoring_masters where id = selected_master and active;
      if not found then raise sqlstate 'PT409' using message = 'Choose an active master.'; end if;
    end if;
  end if;
  saved_id := public.shop_save_tailoring_order(p_id, p_order, p_measurements);
  if saved_id is not null and p_order ? 'master_id' then
    update public.stitching_orders set master_id = selected_master, tailor_id = legacy_id where id = saved_id;
  end if;
  return saved_id;
end;
$$;

revoke all on function public.shop_can_read_module(uuid,text), public.shop_can_read_tailoring(uuid,uuid),
  public.shop_set_staff_modules(uuid,uuid,text[],uuid), public.shop_save_tailoring_with_master(uuid,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.shop_can_read_module(uuid,text), public.shop_can_read_tailoring(uuid,uuid)
  to authenticated, service_role;
grant execute on function public.shop_set_staff_modules(uuid,uuid,text[],uuid),
  public.shop_save_tailoring_with_master(uuid,jsonb,jsonb) to service_role;

notify pgrst, 'reload schema';
commit;
