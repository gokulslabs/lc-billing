begin;
set local lock_timeout = '5s';

-- Restore the previous workflow and retain records created during the rollout.
drop trigger if exists stock_identity on public.inventory_items;
drop trigger if exists keep_stock_unit on public.products;
drop trigger if exists check_new_stock_line on public.invoice_lines;

grant insert, delete on public.inventory_items to service_role;
grant update on public.inventory_number_counter to service_role;

do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid)
    from cron.job where jobname = 'lc-daily-stock-review';
  end if;
end;
$$;

create or replace function public.shop_add_stock(
  p_product_id uuid, p_count integer, p_quantity numeric, p_cost numeric,
  p_supplier_name text, p_supplier_bill_no text
)
returns table (id uuid, inventory_no text, product_id uuid, quantity numeric, status text)
language plpgsql security invoker set search_path = ''
as $$
declare
  finish bigint;
  label_prefix text;
  label_digits integer;
begin
  if p_count is null or p_count not between 1 and 200 then
    raise exception 'Invalid inventory label count';
  end if;

  update public.inventory_number_counter as c set last_number = c.last_number + p_count
  where singleton returning c.last_number, c.prefix, c.digits
  into strict finish, label_prefix, label_digits;

  return query
    with inserted as (
      insert into public.inventory_items as i (
        inventory_no, product_id, quantity, received_quantity, status,
        cost, supplier_name, supplier_bill_no
      )
      select label_prefix || lpad(n::text, greatest(label_digits, length(n::text)), '0'),
             p_product_id, p_quantity, p_quantity, 'available', p_cost, p_supplier_name, p_supplier_bill_no
      from generate_series(finish - p_count + 1, finish) as n
      returning i.id, i.inventory_no, i.product_id, i.quantity, i.status
    )
    select i.id, i.inventory_no, i.product_id, i.quantity, i.status from inserted i
    order by length(i.inventory_no), i.inventory_no collate "C";
end;
$$;

create or replace function public.shop_preview_inventory_item(p_inventory_no text)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with matching as (
  select
    i.inventory_no,
    i.product_id,
    i.quantity,
    i.status,
    p.code as product_code,
    p.name as product_name,
    p.unit,
    p.price,
    g.name as group_name,
    g.discount_percent
  from public.inventory_items i
  join public.products p on p.id = i.product_id
  join public.product_groups g on g.id = p.group_id
  where i.inventory_no = p_inventory_no
  limit 2
)
select case when count(*) = 1 then (
  select jsonb_build_object(
    'inventoryNo', inventory_no,
    'productId', product_id,
    'productCode', product_code,
    'groupName', group_name,
    'productName', product_name,
    'unit', case when unit = 'MT' then 'MT' else 'NO' end,
    'rate', price,
    'discountPercent', discount_percent,
    'status', status,
    'available', case when status = 'available' then quantity else 0 end
  )
  from matching
) else null end
from matching;
$$;

notify pgrst, 'reload schema';
commit;
