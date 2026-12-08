begin;

-- Keep inventory summaries in PostgreSQL so the app does not download every
-- available inventory row just to calculate a few totals.
create function public.shop_dashboard_low_stock()
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with recursive stock as materialized (
  select i.product_id, sum(i.quantity) as quantity
  from public.inventory_items i
  where i.status = 'available' and i.quantity > 0
  group by i.product_id
), low_stock as materialized (
  select p.code, p.name, s.quantity
  from stock s
  join public.products p on p.id = s.product_id
  where p.unit = 'NO'
    and p.id <> '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1'::uuid
    and s.quantity <= 5
), result as (
  select coalesce(jsonb_agg(
    jsonb_build_object('code', code, 'name', name, 'quantity', quantity)
    order by quantity, code
  ), '[]'::jsonb) as products
  from (select code, name, quantity from low_stock order by quantity, code limit 4) top_rows
)
select jsonb_build_object(
  'products', result.products,
  'total', (select count(*) from low_stock)
)
from result;
$$;

create function public.shop_product_group_stock_summary()
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with recursive stock as (
  select i.product_id, sum(i.quantity) as quantity
  from public.inventory_items i
  where i.status = 'available' and i.quantity > 0
  group by i.product_id
), direct_totals as (
  select
    g.id,
    count(p.id) filter (where s.quantity > 0)::integer as available_products,
    round(coalesce(sum(s.quantity) filter (where p.unit <> 'MT'), 0) * 1000) / 1000 as pieces,
    round(coalesce(sum(s.quantity) filter (where p.unit = 'MT'), 0) * 1000) / 1000 as metres
  from public.product_groups g
  left join public.products p
    on p.group_id = g.id
    and p.unit in ('NO', 'MT')
    and p.id <> '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1'::uuid
  left join stock s on s.product_id = p.id and s.quantity > 0
  where g.id <> 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676'::uuid
  group by g.id
), ancestry as (
  select g.id as ancestor_id, g.id as descendant_id, array[g.id] as path
  from public.product_groups g
  where g.id <> 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676'::uuid
  union all
  select parent.id as ancestor_id, ancestry.descendant_id, ancestry.path || parent.id
  from ancestry
  join public.product_groups child on child.id = ancestry.ancestor_id
  join public.product_groups parent on parent.id = child.parent_id
  where parent.id <> 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676'::uuid
    and parent.id <> all(ancestry.path)
), totals as (
  select
    ancestry.ancestor_id as id,
    sum(direct_totals.available_products)::integer as available_products,
    sum(direct_totals.pieces) as pieces,
    sum(direct_totals.metres) as metres
  from ancestry
  join direct_totals on direct_totals.id = ancestry.descendant_id
  group by ancestry.ancestor_id
)
select coalesce(jsonb_object_agg(
  g.id::text,
  jsonb_build_object(
    'availableProducts', t.available_products,
    'pieces', t.pieces,
    'metres', t.metres
  )
), '{}'::jsonb)
from public.product_groups g
join totals t on t.id = g.id
where g.id <> 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676'::uuid;
$$;

-- Barcode scan preview is on the invoice critical path. Return the current
-- stock and current price in one database round trip; never cache this result.
create function public.shop_preview_inventory_item(p_inventory_no text)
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

revoke all on function public.shop_dashboard_low_stock() from public, anon, authenticated;
revoke all on function public.shop_product_group_stock_summary() from public, anon, authenticated;
revoke all on function public.shop_preview_inventory_item(text) from public, anon, authenticated;
grant execute on function public.shop_dashboard_low_stock() to service_role;
grant execute on function public.shop_product_group_stock_summary() to service_role;
grant execute on function public.shop_preview_inventory_item(text) to service_role;

notify pgrst, 'reload schema';

commit;
