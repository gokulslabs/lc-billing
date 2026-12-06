begin;

create or replace function public.shop_item_sales_report(p_from date, p_to date, p_page integer, p_page_size integer)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with dated_invoices as (
  select id, status from public.invoices
  where billed_on between p_from and p_to and status <> 'cancelled'
), item_activity as (
  select coalesce(l.product_code, p.code) as code, coalesce(l.product_name, p.name) as name,
    l.group_name as recorded_category, p.unit, l.quantity as net_quantity, 0::numeric as returned_quantity, l.amount as net_sales
  from dated_invoices i
  join public.invoice_lines l on l.invoice_id = i.id
  join public.products p on p.id = l.product_id
  where i.status <> 'draft'
  union all
  -- A full return can leave the invoice empty. Keep its captured quantity in the report.
  select r.product_code, r.product_name, null, r.unit, 0, r.returned_quantity, 0
  from dated_invoices i
  join public.invoice_item_returns r on r.invoice_id = i.id
), items as (
  select code, max(name) as name, max(recorded_category) as recorded_category, unit,
    sum(net_quantity + returned_quantity) as quantity_before_returns,
    sum(returned_quantity) as quantity_returned,
    sum(net_quantity) as quantity_sold,
    sum(net_sales) as net_sales
  from item_activity
  group by code, unit
), paged as (
  select i.code, i.name, i.unit, i.quantity_before_returns, i.quantity_returned,
    i.quantity_sold, i.net_sales,
    coalesce(nullif(concat_ws(' / ', parent.name, category.name), ''), i.recorded_category) as category
  from items i
  left join public.products p on p.code = i.code
  left join public.product_groups category on category.id = p.group_id
  left join public.product_groups parent on parent.id = category.parent_id
  order by i.net_sales desc, i.code, i.unit
  limit least(greatest(p_page_size, 1), 100)
  offset greatest(p_page - 1, 0) * least(greatest(p_page_size, 1), 100)
)
select jsonb_build_object(
  'products', coalesce((select jsonb_agg(to_jsonb(paged) order by net_sales desc, code, unit) from paged), '[]'::jsonb),
  'unitTotals', coalesce((select jsonb_agg(to_jsonb(totals) order by unit) from (
    select unit, sum(quantity_before_returns) as quantity_before_returns,
      sum(quantity_returned) as quantity_returned, sum(quantity_sold) as quantity_sold,
      sum(net_sales) as net_sales
    from items group by unit
  ) totals), '[]'::jsonb),
  'productTotal', (select count(*) from items),
  'includesTrackedReturns', true
);
$$;

create function public.shop_sales_expense_activity(p_from date, p_to date, p_monthly boolean)
returns table(period date, sales numeric, refunds numeric)
language sql stable security invoker set search_path = ''
as $$
  select case when p_monthly then date_trunc('month', activity.day)::date else activity.day end,
    sum(activity.sales), sum(activity.refunds)
  from (
    select i.billed_on as day, coalesce(sum(l.amount), 0) as sales, 0::numeric as refunds
    from public.invoices i
    left join public.invoice_lines l on l.invoice_id = i.id
    where i.billed_on between p_from and p_to and i.status not in ('draft', 'cancelled')
    group by i.billed_on
    union all
    select p.paid_on, 0::numeric, sum(p.amount)
    from public.payments p
    where p.paid_on between p_from and p_to and p.mode = 'SALES RETURN'
    group by p.paid_on
  ) activity
  group by 1
  order by 1;
$$;

revoke all on function public.shop_sales_expense_activity(date,date,boolean) from public, anon, authenticated;
grant execute on function public.shop_sales_expense_activity(date,date,boolean) to service_role;

notify pgrst, 'reload schema';

commit;
