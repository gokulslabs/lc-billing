begin;

create index invoice_item_returns_invoice_idx on public.invoice_item_returns (invoice_id);

create or replace function public.shop_item_sales_report(p_from date, p_to date, p_page integer, p_page_size integer)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with dated_invoices as (
  select id, status from public.invoices
  where billed_on between p_from and p_to and status <> 'cancelled'
), item_activity as (
  select coalesce(l.product_code, p.code) as code, coalesce(l.product_name, p.name) as name,
    p.unit, l.quantity as net_quantity, 0::numeric as returned_quantity, l.amount as net_sales
  from dated_invoices i
  join public.invoice_lines l on l.invoice_id = i.id
  join public.products p on p.id = l.product_id
  where i.status <> 'draft'
  union all
  -- A full return can leave the invoice empty. Keep its captured quantity in the report.
  select r.product_code, r.product_name, r.unit, 0, r.returned_quantity, 0
  from dated_invoices i
  join public.invoice_item_returns r on r.invoice_id = i.id
), items as (
  select code, max(name) as name, unit,
    sum(net_quantity + returned_quantity) as quantity_before_returns,
    sum(returned_quantity) as quantity_returned,
    sum(net_quantity) as quantity_sold,
    sum(net_sales) as net_sales
  from item_activity
  group by code, unit
), paged as (
  select * from items order by net_sales desc, code, unit
  limit least(greatest(p_page_size, 1), 100)
  offset greatest(p_page - 1, 0) * least(greatest(p_page_size, 1), 100)
)
select jsonb_build_object(
  'products', coalesce((select jsonb_agg(to_jsonb(paged) order by net_sales desc, code, unit) from paged), '[]'::jsonb),
  'productTotal', (select count(*) from items),
  'includesTrackedReturns', true
);
$$;

notify pgrst, 'reload schema';

commit;
