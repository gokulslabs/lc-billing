begin;

alter table public.expense_records
  add column category text check (length(category) <= 80),
  add column payee text check (length(payee) <= 120);

create function public.shop_tailoring_analytics(
  p_from date, p_to date, p_today date, p_page integer, p_page_size integer, p_search text
) returns jsonb
language sql stable security invoker set search_path = ''
as $$
with orders as (
  select o.id, o.order_no, o.ordered_on, o.delivery_on, o.status, o.amount, o.customer_id,
    coalesce(c.name, '') as customer_name, coalesce(sp.name, 'Unspecified') as garment,
    (o.status in ('PENDING', 'TRIAL') and o.delivery_on < p_today) as overdue
  from public.stitching_orders o
  join public.customers c on c.id = o.customer_id
  left join public.stitching_products sp on sp.id = o.stitching_product_id
  where not o.customer_record
), matches as (
  select * from orders
  where (ordered_on between p_from and p_to or overdue or status = 'READY')
    and (p_search = '' or order_no ilike '%' || p_search || '%'
      or customer_name ilike '%' || p_search || '%' or garment ilike '%' || p_search || '%')
), paged as (
  select * from matches order by ordered_on desc, order_no desc, id
  limit least(greatest(p_page_size, 1), 100)
  offset greatest(p_page - 1, 0) * least(greatest(p_page_size, 1), 100)
), groups as (
  select garment,
    count(*) filter (where ordered_on between p_from and p_to) as received,
    count(*) filter (where status in ('PENDING', 'TRIAL')) as pending,
    count(*) filter (where overdue) as overdue,
    count(*) filter (where status = 'READY') as ready,
    count(*) filter (where status = 'DELIVERED' and ordered_on between p_from and p_to) as delivered
  from orders
  group by garment
)
select jsonb_build_object(
  'rows', coalesce((select jsonb_agg(to_jsonb(paged) order by ordered_on desc, order_no desc, id) from paged), '[]'::jsonb),
  'total', (select count(*) from matches),
  'summary', jsonb_build_object(
    'received', coalesce((select sum(received) from groups), 0),
    'pending', coalesce((select sum(pending) from groups), 0),
    'overdue', coalesce((select sum(overdue) from groups), 0),
    'ready', coalesce((select sum(ready) from groups), 0),
    'delivered', coalesce((select sum(delivered) from groups), 0),
    'customerRecords', (select count(*) from public.stitching_orders where customer_record)
  ),
  'garments', coalesce((select jsonb_agg(to_jsonb(groups) order by received desc, garment) from groups), '[]'::jsonb)
);
$$;

revoke all on function public.shop_tailoring_analytics(date,date,date,integer,integer,text)
from public, anon, authenticated;
grant execute on function public.shop_tailoring_analytics(date,date,date,integer,integer,text) to service_role;
create function public.shop_item_sales_report(p_from date, p_to date, p_page integer, p_page_size integer)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with products as (
  select pr.id, pr.code, pr.name, pr.unit,
    sum(l.quantity)::numeric as quantity_sold, sum(l.amount)::numeric as net_sales
  from public.invoices i
  join public.invoice_lines l on l.invoice_id = i.id
  join public.products pr on pr.id = l.product_id
  where i.status not in ('draft', 'cancelled') and i.billed_on between p_from and p_to
  group by pr.id
), paged as (
  select * from products order by net_sales desc, id
  limit least(greatest(p_page_size, 1), 100)
  offset greatest(p_page - 1, 0) * least(greatest(p_page_size, 1), 100)
)
select jsonb_build_object(
  'products', coalesce((select jsonb_agg(to_jsonb(paged) order by net_sales desc, id) from paged), '[]'::jsonb),
  'productTotal', (select count(*) from products)
);
$$;

revoke all on function public.shop_item_sales_report(date,date,integer,integer) from public, anon, authenticated;
grant execute on function public.shop_item_sales_report(date,date,integer,integer) to service_role;

create function public.shop_delete_expense_only(p_id uuid)
returns boolean
language sql volatile security invoker set search_path = ''
as $$
  with removed as (
    delete from public.expense_records e
    where e.id = p_id and e.sheet = 'ledger'
      and jsonb_typeof(e.details -> 'cells') = 'array'
      and upper(btrim(coalesce(e.details -> 'cells' ->> 0, ''))) <> 'TOT EXPENSES'
      and not exists (
        select 1 from jsonb_array_elements_text(
          case when jsonb_typeof(e.details -> 'cells') = 'array'
            then e.details -> 'cells' else '[]'::jsonb end
        ) with ordinality as fields(value, position)
        where position > 3 and btrim(value) <> ''
      )
    returning id
  )
  select exists(select 1 from removed);
$$;

revoke all on function public.shop_delete_expense_only(uuid) from public, anon, authenticated;
grant execute on function public.shop_delete_expense_only(uuid) to service_role;

notify pgrst, 'reload schema';

commit;
