begin;

alter table public.products
  add column size_label text check (length(size_label) <= 40);

create function public.shop_stock_by_product(
  p_search text, p_category_id uuid, p_stock text, p_page integer
)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with candidates as (
  select
    p.id, p.code, p.name, p.unit, p.price, p.size_label as size,
    g.id as group_id, g.name as group_name, g.code as group_code, g.discount_percent,
    coalesce(parent.name, g.name) as category_name,
    case when g.parent_id is not null then g.name end as subcategory_name
  from public.products p
  join public.product_groups g on g.id = p.group_id
  left join public.product_groups parent on parent.id = g.parent_id
  where p.unit in ('NO', 'MT')
    and (p_category_id is null or g.id = p_category_id or g.parent_id = p_category_id)
    and (coalesce(p_search, '') = '' or
      strpos(lower(concat_ws(' ', p.name, p.code, p.size_label)), lower(p_search)) > 0)
), stock as (
  select i.product_id, sum(i.quantity) as quantity
  from public.inventory_items i
  join candidates p on p.id = i.product_id
  where i.status = 'available' and i.quantity > 0
  group by i.product_id
), matching as (
  select p.*, coalesce(s.quantity, 0) as available_quantity
  from candidates p
  left join stock s on s.product_id = p.id
  where p_stock = 'all'
    or (p_stock = 'available' and s.quantity > 0)
    or (p_stock = 'sold-out' and s.quantity is null)
), paged as (
  select * from matching order by lower(name), code, id
  limit 50 offset 50 * greatest(0, least(p_page, 400) - 1)
)
select jsonb_build_object(
  'total', (select count(*) from matching),
  'products', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'code', code, 'name', name, 'unit', unit, 'price', price, 'size', size,
      'groupId', group_id, 'groupName', group_name, 'groupCode', group_code,
      'discountPercent', discount_percent, 'categoryName', category_name,
      'subcategoryName', subcategory_name, 'availableQuantity', available_quantity
    ) order by lower(name), code, id)
    from paged
  ), '[]'::jsonb)
);
$$;

revoke all on function public.shop_stock_by_product(text,uuid,text,integer)
  from public, anon, authenticated;
grant execute on function public.shop_stock_by_product(text,uuid,text,integer)
  to service_role;

notify pgrst, 'reload schema';

commit;
