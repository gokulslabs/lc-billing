-- A SALES RETURN entry settles part of a bill without adding to receipts.
-- A physical return already reduces the net line value. Never deduct it again.
-- No payments, refunds, historical totals or stock records are written here.
-- Existing shop_bill_amounts is retained for callers expecting total settlement.

CREATE OR REPLACE FUNCTION public.shop_bill_breakdown(p_ids uuid[])
 RETURNS TABLE(invoice_id uuid, gross numeric, net numeric, collected numeric, return_credit numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select i.id, l.gross, l.net, p.collected, p.return_credit
  from public.invoices i
  cross join lateral (
    select coalesce(sum(round(quantity * rate, 2)), 0) as gross,
           coalesce(sum(amount), 0) as net
    from public.invoice_lines where invoice_id = i.id
  ) l
  cross join lateral (
    select coalesce(sum(amount) filter (where mode is distinct from 'SALES RETURN'), 0) as collected,
           coalesce(sum(amount) filter (where mode = 'SALES RETURN'), 0) as return_credit
    from public.payments
    where invoice_id = i.id and mode is distinct from 'PENDING'
  ) p
  where i.id = any(p_ids)
  order by i.id;
$function$;

revoke all on function public.shop_bill_breakdown(uuid[]) from public, anon, authenticated;
grant execute on function public.shop_bill_breakdown(uuid[]) to service_role;

CREATE OR REPLACE FUNCTION public.shop_day_close(p_day date, p_modes text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with bills as (
    select x.net, x.net - x.collected - x.return_credit as balance
    from public.shop_bill_breakdown(array(
      select id from public.invoices
      where billed_on = p_day and status not in ('cancelled', 'draft')
    )) x
  ), bill_totals as (
    select count(*) as bills, coalesce(sum(net), 0) as billed,
           coalesce(sum(greatest(balance, 0)), 0) as due,
           coalesce(sum(greatest(-balance, 0)) filter (where net >= 0), 0) as refund_due, count(*) filter (where balance > 0) as unpaid
    from bills
  ), payment_totals as (
    select mode, sum(amount) as amount
    from public.payments where paid_on = p_day group by mode
  ), payments as (
    select coalesce(sum(amount) filter (where mode is distinct from 'PENDING' and mode is distinct from 'SALES RETURN'), 0) as collected,
           coalesce(sum(amount) filter (where mode = 'SALES RETURN'), 0) as return_credit,
           coalesce(sum(amount) filter (where mode = 'PENDING'), 0) as pending
    from payment_totals
  )
  select jsonb_build_object(
    'date', p_day, 'bills', b.bills, 'billed', b.billed, 'due', b.due, 'unpaid', b.unpaid,
    'collected', p.collected, 'pending', p.pending, 'returnCredit', p.return_credit, 'refundDue', b.refund_due,
    'modes', coalesce((
      select jsonb_agg(jsonb_build_object('mode', m.mode, 'amount', coalesce(t.amount, 0)) order by m.ordinal)
      from unnest(p_modes) with ordinality as m(mode, ordinal)
      left join payment_totals t on t.mode = m.mode
      where m.mode not in ('PENDING', 'SALES RETURN')
    ), '[]'::jsonb)
  )
  from bill_totals b cross join payments p;
$function$;

CREATE OR REPLACE FUNCTION public.shop_due_report(p_new_counter_from date, p_old boolean, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with open_invoices as (
  select i.id, i.bill_no, i.customer_id, i.billed_on, i.status, i.remarks
  from public.invoices i
  where i.status in ('open', 'partial')
    and (i.billed_on < p_new_counter_from) = p_old
), line_totals as (
  select l.invoice_id,
    sum(round(l.quantity * l.rate, 2))::numeric as gross,
    sum(l.amount)::numeric as net
  from public.invoice_lines l
  join open_invoices i on i.id = l.invoice_id
  group by l.invoice_id
), payment_totals as (
  select p.invoice_id, sum(p.amount)::numeric as settled,
    sum(p.amount) filter (where p.mode = 'SALES RETURN') as return_credit
  from public.payments p
  join open_invoices i on i.id = p.invoice_id
  where p.mode is distinct from 'PENDING'
  group by p.invoice_id
), balances as (
  select i.id, i.bill_no, i.customer_id, coalesce(c.name, '') as customer_name,
    i.billed_on, i.status, i.remarks,
    coalesce(l.gross, 0)::numeric as gross,
    coalesce(l.net, 0)::numeric as net,
    coalesce(p.settled, 0) - coalesce(p.return_credit, 0) as collected,
    coalesce(p.return_credit, 0) as return_credit,
    round(coalesce(l.net, 0) - coalesce(p.settled, 0), 2)::numeric as balance
  from open_invoices i
  join public.customers c on c.id = i.customer_id
  left join line_totals l on l.invoice_id = i.id
  left join payment_totals p on p.invoice_id = i.id
  where round(coalesce(l.net, 0) - coalesce(p.settled, 0), 2) > 0.001
), page as (
  select * from balances
  order by billed_on asc, id asc
  offset greatest(p_offset, 0)
  limit p_limit
)
select jsonb_build_object(
  'invoices', coalesce((select jsonb_agg(jsonb_build_object(
    'id', id, 'billNo', bill_no, 'customerId', customer_id,
    'customerName', customer_name, 'billedOn', billed_on,
    'status', status, 'remarks', remarks, 'gross', gross,
    'discount', gross - net, 'total', net, 'collected', collected, 'returnCredit', return_credit, 'refundDue', 0, 'balance', balance
  ) order by billed_on asc, id asc) from page), '[]'::jsonb),
  'total', (select count(*) from balances),
  'balance', (select coalesce(sum(balance), 0) from balances),
  'books', case when p_old then 'old' else 'new' end
);
$function$;

CREATE OR REPLACE FUNCTION public.shop_pending_report(p_new_counter_from date, p_old boolean, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with balances as (
    select b.id, b.bill_no, b.billed_on, coalesce(c.name, '') as customer_name,
      l.net as invoiced, p.paid, p.return_credit, l.net - p.settled as balance,
      case when p.settled > 0 then 'partial' else 'open' end as status
    from public.invoices b
    left join public.customers c on c.id = b.customer_id
    cross join lateral (
      select coalesce(sum(amount), 0) as net from public.invoice_lines where invoice_id = b.id
    ) l
    cross join lateral (
      select coalesce(sum(amount), 0) as settled,
        coalesce(sum(amount) filter (where mode is distinct from 'SALES RETURN'), 0) as paid,
        coalesce(sum(amount) filter (where mode = 'SALES RETURN'), 0) as return_credit
      from public.payments
      where invoice_id = b.id and mode is distinct from 'PENDING'
    ) p
    where b.status in ('open', 'partial')
      and (b.billed_on < p_new_counter_from) = p_old
      and l.net > p.settled
  ), page as (
    select * from balances order by billed_on, id limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'pending', coalesce((
      select jsonb_agg(jsonb_build_object(
        'billNo', b.bill_no, 'billedOn', b.billed_on, 'customerName', b.customer_name,
        'showroom', r.showroom, 'invoiced', b.invoiced, 'paid', b.paid, 'returnCredit', b.return_credit,
        'balance', b.balance, 'status', b.status
      ) order by b.billed_on, b.id)
      from page b
      cross join lateral (
        select string_agg(s.showroom, ', ' order by s.first_id) as showroom
        from (
          select showroom, min(id::text) as first_id
          from public.payments where invoice_id = b.id and mode is distinct from 'PENDING'
            and showroom is not null and showroom <> ''
          group by showroom
        ) s
      ) r
    ), '[]'::jsonb),
    'total', count(*),
    'totals', jsonb_build_object('invoiced', coalesce(sum(invoiced), 0),
      'paid', coalesce(sum(paid), 0), 'returnCredit', coalesce(sum(return_credit), 0), 'balance', coalesce(sum(balance), 0))
  )
  from balances;
$function$;

CREATE OR REPLACE FUNCTION public.shop_customer_totals(p_customer_id uuid)
 RETURNS TABLE(billed numeric, collected numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
select
  coalesce((
    select sum(l.amount)
    from public.invoices i
    join public.invoice_lines l on l.invoice_id = i.id
    where i.customer_id = p_customer_id and i.status not in ('cancelled', 'draft')
  ), 0)::numeric,
  coalesce((
    select sum(p.amount)
    from public.invoices i
    join public.payments p on p.invoice_id = i.id
    where i.customer_id = p_customer_id and i.status not in ('cancelled', 'draft')
      and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN'
  ), 0)::numeric;
$function$;

CREATE OR REPLACE FUNCTION public.shop_dashboard_summary(p_day date, p_new_counter_from date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with scoped_bills as (
    select id, billed_on, status
    from public.invoices
    where status in ('open', 'partial')
       or (billed_on = p_day and status not in ('cancelled', 'draft'))
  ), bill_totals as (
    select b.*,
      coalesce(l.net, 0) as net,
      coalesce(l.quantity, 0) as quantity,
      coalesce(p.paid, 0) as paid
    from scoped_bills b
    cross join lateral (
      select sum(amount) as net, sum(quantity) as quantity
      from public.invoice_lines where invoice_id = b.id
    ) l
    cross join lateral (
      select sum(amount) as paid from public.payments
      where invoice_id = b.id and mode is distinct from 'PENDING'
    ) p
  ), daily_bills as (
    select count(*) as bills, coalesce(sum(net), 0) as net,
      coalesce(sum(quantity), 0) as quantity, coalesce(sum(greatest(net - paid, 0)), 0) as due
    from bill_totals where billed_on = p_day
  ), outstanding as (
    select
      count(*) filter (where billed_on >= p_new_counter_from) as new_count,
      coalesce(sum(net - paid) filter (where billed_on >= p_new_counter_from), 0) as new_amount,
      count(*) filter (where billed_on < p_new_counter_from) as old_count,
      coalesce(sum(net - paid) filter (where billed_on < p_new_counter_from), 0) as old_amount
    from bill_totals where status in ('open', 'partial') and net > paid
  ), daily_payments as (
    select coalesce(sum(amount), 0) as collected,
      coalesce(sum(amount) filter (where mode = 'CASH'), 0) as cash,
      coalesce(sum(amount) filter (where mode = 'UPI'), 0) as upi,
      coalesce(sum(amount) filter (where mode = 'CARD'), 0) as card
    from public.payments where paid_on = p_day and mode is distinct from 'PENDING' and mode is distinct from 'SALES RETURN'
  ), stitching as (
    select count(*) filter (where status = 'READY') as ready,
      count(*) filter (where status in ('PENDING', 'TRIAL') and delivery_on = p_day) as due_today,
      count(*) filter (where status in ('PENDING', 'TRIAL') and delivery_on < p_day) as overdue
    from public.stitching_orders
  )
  select jsonb_build_object(
    'salesAmount', d.net, 'salesQuantity', d.quantity, 'billsToday', d.bills,
    'collections', p.collected, 'dueOnToday', d.due,
    'unpaidBills', o.new_count, 'unpaidAmount', o.new_amount,
    'oldUnpaidBills', o.old_count, 'oldUnpaidAmount', o.old_amount,
    'readyStitching', s.ready, 'dueTodayStitching', s.due_today, 'overdueStitching', s.overdue,
    'cash', p.cash, 'upi', p.upi, 'card', p.card
  )
  from daily_bills d cross join outstanding o cross join daily_payments p cross join stitching s;
$function$;

CREATE OR REPLACE FUNCTION public.shop_business_analytics(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with active_invoices as (
  select i.id, i.customer_id, i.billed_on,
    coalesce(sum(l.amount), 0)::numeric as net
  from public.invoices i
  left join public.invoice_lines l on l.invoice_id = i.id
  where i.status not in ('draft', 'cancelled')
  group by i.id
), paid_by_invoice as (
  select p.invoice_id, sum(p.amount)::numeric as paid
  from public.payments p
  join active_invoices i on i.id = p.invoice_id
  where p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN'
  group by p.invoice_id
), sales_by_date as (
  select i.billed_on as day, sum(i.net)::numeric as sales
  from active_invoices i
  where i.billed_on between p_from and p_to
  group by i.billed_on
), collections_by_date as (
  select p.paid_on as day, sum(p.amount)::numeric as collected
  from public.payments p
  join active_invoices i on i.id = p.invoice_id
  where p.paid_on between p_from and p_to
    and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN'
  group by p.paid_on
), trend as (
  select coalesce(s.day, c.day) as day,
    coalesce(s.sales, 0)::numeric as sales,
    coalesce(c.collected, 0)::numeric as collected
  from sales_by_date s
  full outer join collections_by_date c on c.day = s.day
), methods as (
  select coalesce(p.mode, 'Not recorded') as method, sum(p.amount)::numeric as collected
  from public.payments p
  join active_invoices i on i.id = p.invoice_id
  where p.paid_on between p_from and p_to
    and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN'
  group by coalesce(p.mode, 'Not recorded')
), lifetime_customers as (
  select c.id, c.name,
    count(i.id)::integer as bill_count,
    coalesce(sum(i.net), 0)::numeric as net_sales,
    coalesce(sum(p.paid), 0)::numeric as collected
  from public.customers c
  join active_invoices i on i.customer_id = c.id
  left join paid_by_invoice p on p.invoice_id = i.id
  group by c.id, c.name
), lifetime_products as (
  select p.id, p.code, p.name, p.unit,
    coalesce(sum(l.quantity), 0)::numeric as quantity_sold,
    coalesce(sum(l.amount), 0)::numeric as net_sales
  from public.products p
  join public.invoice_lines l on l.product_id = p.id
  join active_invoices i on i.id = l.invoice_id
  group by p.id, p.code, p.name, p.unit
), product_stock as (
  select p.id, p.group_id, p.price,
    coalesce(sum(i.quantity) filter (where i.status = 'available'), 0)::numeric as quantity
  from public.products p
  left join public.inventory_items i on i.product_id = p.id
  group by p.id, p.group_id, p.price
), inventory_groups as (
  select g.id, g.name,
    count(*) filter (where s.quantity > 0)::integer as stocked_styles,
    sum(s.quantity)::numeric as quantity,
    sum(s.quantity * s.price)::numeric as retail_value
  from public.product_groups g
  join product_stock s on s.group_id = g.id
  group by g.id, g.name
), summary as (
  select
    (select count(*)::integer from active_invoices where billed_on between p_from and p_to) as bill_count,
    (select coalesce(sum(net), 0)::numeric from active_invoices where billed_on between p_from and p_to) as net_sales,
    (select coalesce(sum(p.amount), 0)::numeric from public.payments p
      join active_invoices i on i.id = p.invoice_id
      where p.paid_on between p_from and p_to and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN') as collected,
    (select count(*)::integer from product_stock where quantity > 0) as stocked_styles,
    (select count(*)::integer from public.products) as catalogue_styles,
    (select coalesce(sum(quantity * price), 0)::numeric from product_stock) as retail_stock_value,
    (select count(*)::integer from lifetime_customers where collected > 0) as paying_customers,
    (select count(*)::integer from public.customers) as customer_count
)
select jsonb_build_object(
  'summary', (select to_jsonb(summary) from summary),
  'bucket', case when p_to - p_from > 62 then 'month' else 'day' end,
  'trend', coalesce((select jsonb_agg(jsonb_build_object(
    'date', date_bucket,
    'label', case when p_to - p_from > 62 then to_char(date_bucket, 'Mon YY') else to_char(date_bucket, 'DD Mon') end,
    'sales', sales, 'collected', collected
  ) order by date_bucket) from (
    select case when p_to - p_from > 62 then date_trunc('month', day)::date else day end as date_bucket,
      sum(sales)::numeric as sales, sum(collected)::numeric as collected
    from trend group by date_bucket
  ) grouped_trend), '[]'::jsonb),
  'paymentMethods', coalesce((select jsonb_agg(jsonb_build_object(
    'method', method, 'collected', collected
  ) order by collected desc) from methods), '[]'::jsonb),
  'topProducts', coalesce((select jsonb_agg(jsonb_build_object(
    'code', code, 'name', name, 'unit', unit, 'quantitySold', quantity_sold, 'netSales', net_sales
  ) order by quantity_sold desc, net_sales desc) from (
    select * from lifetime_products order by quantity_sold desc, net_sales desc limit 10
  ) ranked_products), '[]'::jsonb),
  'topCustomers', coalesce((select jsonb_agg(jsonb_build_object(
    'name', name, 'billCount', bill_count, 'netSales', net_sales, 'collected', collected
  ) order by collected desc, net_sales desc) from (
    select * from lifetime_customers where collected > 0
    order by collected desc, net_sales desc limit 10
  ) ranked_customers), '[]'::jsonb),
  'inventoryGroups', coalesce((select jsonb_agg(jsonb_build_object(
    'name', name, 'stockedStyles', stocked_styles, 'quantity', quantity, 'retailValue', retail_value
  ) order by retail_value desc) from inventory_groups), '[]'::jsonb)
);
$function$;

CREATE OR REPLACE FUNCTION public.shop_advanced_analytics(p_from date, p_to date, p_section text DEFAULT 'overview'::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25, p_search text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_result jsonb;
  v_offset integer := greatest(coalesce(p_page, 1) - 1, 0) * least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_limit integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_search text := '%' || coalesce(p_search, '') || '%';
  v_days integer := greatest(p_to - p_from + 1, 1);
  v_prev_from date := p_from - greatest(p_to - p_from + 1, 1);
  v_prev_to date := p_from - 1;
begin
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Invalid date range';
  end if;

  if p_section = 'overview' then
    with bills as (
      select i.id, i.customer_id, i.billed_on,
        coalesce(sum(l.amount), 0)::numeric as net,
        coalesce(sum(round(l.quantity * l.rate, 2)), 0)::numeric as gross
      from public.invoices i left join public.invoice_lines l on l.invoice_id = i.id
      where i.status not in ('draft', 'cancelled')
      group by i.id
    ), paid as (
      select p.invoice_id, sum(p.amount)::numeric as amount from public.payments p
      where p.mode is distinct from 'PENDING' and p.paid_on <= p_to group by p.invoice_id
    ), current_stats as (
      select count(*)::integer as bill_count,
        coalesce(sum(b.net),0)::numeric as net_sales,
        coalesce(sum(b.gross),0)::numeric as gross_sales,
        (select coalesce(sum(pm.amount),0)::numeric from public.payments pm join bills pb on pb.id=pm.invoice_id
          where pm.paid_on between p_from and p_to and pm.mode is distinct from 'PENDING' and pm.mode is distinct from 'SALES RETURN') as collected,
        count(distinct b.customer_id)::integer as customers,
        count(distinct b.customer_id) filter (where b.customer_id in (
          select customer_id from bills where billed_on < p_from group by customer_id
        ))::integer as returning_customers
      from bills b left join paid p on p.invoice_id=b.id
      where b.billed_on between p_from and p_to
    ), previous_stats as (
      select count(*)::integer as bill_count, coalesce(sum(b.net),0)::numeric as net_sales,
        (select coalesce(sum(pm.amount),0)::numeric from public.payments pm join bills pb on pb.id=pm.invoice_id
          where pm.paid_on between v_prev_from and v_prev_to and pm.mode is distinct from 'PENDING' and pm.mode is distinct from 'SALES RETURN') as collected
      from bills b where b.billed_on between v_prev_from and v_prev_to
    ), trend as (
      select d.day, coalesce(s.sales,0)::numeric as sales, coalesce(c.collected,0)::numeric as collected
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d(day)
      left join (select billed_on as date_day, sum(net) sales from bills where billed_on between p_from and p_to group by billed_on) s on s.date_day=d.day::date
      left join (select p.paid_on as date_day, sum(p.amount) collected from public.payments p join bills b on b.id=p.invoice_id where p.paid_on between p_from and p_to and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN' group by p.paid_on) c on c.date_day=d.day::date
    )
    select jsonb_build_object(
      'summary', (select to_jsonb(x) || jsonb_build_object('average_bill_value', case when bill_count=0 then 0 else net_sales/bill_count end,
        'outstanding_balance',(select coalesce(sum(greatest(b.net-coalesce(pm.amount,0),0)),0)::numeric from bills b left join paid pm on pm.invoice_id=b.id where b.billed_on<=p_to)) from current_stats x),
      'previous', (select to_jsonb(x) || jsonb_build_object('average_bill_value', case when bill_count=0 then 0 else net_sales/bill_count end) from previous_stats x),
      'trend', coalesce((select jsonb_agg(jsonb_build_object('date',day,'sales',sales,'collected',collected) order by day) from trend), '[]'::jsonb),
      'weeklyTrend', coalesce((select jsonb_agg(jsonb_build_object('date',week_start,'sales',sales,'collected',collected) order by week_start) from (select date_trunc('week',day)::date week_start,sum(sales) sales,sum(collected) collected from trend group by 1) q), '[]'::jsonb),
      'monthlyTrend', coalesce((select jsonb_agg(jsonb_build_object('date',month_start,'sales',sales,'collected',collected) order by month_start) from (select date_trunc('month',day)::date month_start,sum(sales) sales,sum(collected) collected from trend group by 1) q), '[]'::jsonb)
    ) into v_result;
  elsif p_section = 'customers' then
    with eligible as (
      select i.id, i.customer_id, i.billed_on, coalesce(sum(l.amount),0)::numeric net
      from public.invoices i left join public.invoice_lines l on l.invoice_id=i.id
      where i.status not in ('draft','cancelled') group by i.id
    ), balances as (
      select e.customer_id, count(*) filter(where e.billed_on between p_from and p_to)::integer bill_count,
        count(distinct e.billed_on) filter(where e.billed_on between p_from and p_to)::integer visit_days,
        greatest(coalesce(sum(e.net) filter(where e.billed_on between p_from and p_to),0)-
          coalesce(sum(coalesce(pay.return_amount,0)) filter(where e.billed_on between p_from and p_to),0),0)::numeric spend,
        min(e.billed_on) filter(where e.billed_on between p_from and p_to) first_purchase,
        max(e.billed_on) filter(where e.billed_on between p_from and p_to) last_purchase,
        coalesce(sum(greatest(e.net-coalesce(pay.amount,0),0)) filter(where e.billed_on<=p_to),0)::numeric lifetime_due
      from eligible e left join (select invoice_id,sum(amount) amount,
        sum(amount) filter(where mode='SALES RETURN') return_amount
        from public.payments where mode is distinct from 'PENDING' and paid_on<=p_to group by invoice_id) pay on pay.invoice_id=e.id
      group by e.customer_id
    ), ranked as (
      select c.id,c.name,c.phone,b.bill_count,b.visit_days,b.spend,b.first_purchase,b.last_purchase,
        case when b.bill_count=0 then 0 else b.spend/b.bill_count end average_bill_value,
        b.lifetime_due as outstanding,
        case when exists(select 1 from eligible x where x.customer_id=c.id and x.billed_on < p_from) then 'Returning' else 'New' end customer_type
      from balances b join public.customers c on c.id=b.customer_id
      where b.bill_count>0 and (p_search='' or c.name ilike v_search or coalesce(c.phone,'') ilike v_search)
    ), page_rows as (
      select * from ranked order by spend desc, visit_days desc, bill_count desc, name limit v_limit offset v_offset
    )
    select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page_rows)) from page_rows),'[]'::jsonb),
      'total',(select count(*) from ranked),
      'customerSummary',(select jsonb_build_object('customerCount',count(*),'newCustomers',count(*) filter(where customer_type='New'),
        'returningCustomers',count(*) filter(where customer_type='Returning'),
        'returningShare',case when count(*)=0 then 0 else count(*) filter(where customer_type='Returning')::numeric/count(*)*100 end,
        'top10SpendShare',case when coalesce(sum(spend),0)=0 then 0 else
          (select coalesce(sum(spend),0) from (select spend from ranked order by spend desc limit 10) top_rows)::numeric/sum(spend)*100 end) from ranked),
      'topSpend',coalesce((select jsonb_agg(to_jsonb(t) order by spend desc) from (select * from ranked order by spend desc, name limit 10) t),'[]'::jsonb),
      'topVisitDays',coalesce((select jsonb_agg(to_jsonb(t) order by visit_days desc) from (select * from ranked order by visit_days desc, spend desc, name limit 10) t),'[]'::jsonb),
      'topBills',coalesce((select jsonb_agg(to_jsonb(t) order by bill_count desc) from (select * from ranked order by bill_count desc, spend desc, name limit 10) t),'[]'::jsonb)) into v_result;
  elsif p_section = 'sales' then
    with eligible as (
      select i.id,i.bill_no,i.customer_id,i.billed_on,i.status, coalesce(sum(l.amount),0)::numeric net,
        coalesce(sum(round(l.quantity*l.rate,2)),0)::numeric gross
      from public.invoices i left join public.invoice_lines l on l.invoice_id=i.id
      where i.status not in ('draft','cancelled') and i.billed_on between p_from and p_to group by i.id
    ), groups as (
      select g.id,g.name, sum(l.amount)::numeric net_sales,
        sum(l.quantity) filter(where pr.unit='NO')::numeric pieces_sold,
        sum(l.quantity) filter(where pr.unit='MT')::numeric metres_sold
      from eligible i join public.invoice_lines l on l.invoice_id=i.id join public.products pr on pr.id=l.product_id join public.product_groups g on g.id=pr.group_id
      group by g.id,g.name
    ), products as (
      select pr.id,pr.code,pr.name,pr.unit,sum(l.quantity)::numeric quantity_sold,sum(l.amount)::numeric net_sales
      from eligible i join public.invoice_lines l on l.invoice_id=i.id join public.products pr on pr.id=l.product_id
      group by pr.id,pr.code,pr.name,pr.unit
    ), payments as (
      select coalesce(p.mode,'Not recorded') method,sum(p.amount)::numeric amount
      from public.payments p join public.invoices i on i.id=p.invoice_id
      where i.status not in ('draft','cancelled') and p.mode is distinct from 'PENDING' and p.mode is distinct from 'SALES RETURN' and p.paid_on between p_from and p_to group by 1
    ), due as (
      select i.id,i.bill_no,i.billed_on,c.name customer_name, sum(l.amount)::numeric net,
        coalesce(p.amount,0)::numeric paid, greatest(sum(l.amount)-coalesce(p.amount,0),0)::numeric balance
      from public.invoices i join public.customers c on c.id=i.customer_id left join public.invoice_lines l on l.invoice_id=i.id
      left join (select invoice_id,sum(amount) amount from public.payments where mode is distinct from 'PENDING' and paid_on<=p_to group by invoice_id) p on p.invoice_id=i.id
      where i.status not in ('draft','cancelled') and i.billed_on <= p_to group by i.id,c.name,p.amount
      having sum(l.amount)>coalesce(p.amount,0)
    ), sales_rows as (
      select e.id,e.bill_no,e.billed_on,e.customer_id,c.name customer_name,e.gross,e.net,(e.gross-e.net)::numeric discount from eligible e join public.customers c on c.id=e.customer_id
    ), grouped_rows as (
      select * from groups where p_search='' or name ilike v_search order by net_sales desc limit v_limit offset v_offset
    ), product_rows as (
      select * from products where p_search='' or code ilike v_search or name ilike v_search order by net_sales desc limit v_limit offset v_offset
    ), quantity_rows as (
      select * from products where p_search='' or code ilike v_search or name ilike v_search order by quantity_sold desc,net_sales desc limit 10
    ), bills_rows as (
      select * from sales_rows where p_search='' or bill_no ilike v_search or customer_name ilike v_search order by billed_on desc,id limit v_limit offset v_offset
    )
    select jsonb_build_object(
      'summary',jsonb_build_object('grossSales',(select coalesce(sum(gross),0) from eligible),'discounts',(select coalesce(sum(gross-net),0) from eligible),'netSales',(select coalesce(sum(net),0) from eligible),'collections',(select coalesce(sum(amount),0) from payments),
        'cancelledBillValue',(select coalesce(sum(l.amount),0) from public.invoices i join public.invoice_lines l on l.invoice_id=i.id where i.status='cancelled' and i.billed_on between p_from and p_to),
        'salesReturnCredits',(select coalesce(sum(p.amount),0) from public.payments p join public.invoices i on i.id=p.invoice_id where i.status not in ('draft','cancelled') and p.mode='SALES RETURN' and p.paid_on between p_from and p_to)),
      'methods',coalesce((select jsonb_agg(to_jsonb(payments) order by amount desc) from payments),'[]'::jsonb),
      'aging',jsonb_build_object('0_30',(select coalesce(sum(balance),0) from due where billed_on >= (p_to-30)), '31_60',(select coalesce(sum(balance),0) from due where billed_on < p_to-30 and billed_on >= p_to-60), '61_90',(select coalesce(sum(balance),0) from due where billed_on < p_to-60 and billed_on >= p_to-90), 'over_90',(select coalesce(sum(balance),0) from due where billed_on < p_to-90)),
      'groups',coalesce((select jsonb_agg(to_jsonb(grouped_rows)) from grouped_rows),'[]'::jsonb), 'groupTotal',(select count(*) from groups where p_search='' or name ilike v_search),
      'products',coalesce((select jsonb_agg(to_jsonb(product_rows)) from product_rows),'[]'::jsonb), 'productTotal',(select count(*) from products where p_search='' or code ilike v_search or name ilike v_search),
      'productsByQuantity',coalesce((select jsonb_agg(to_jsonb(quantity_rows) order by quantity_sold desc) from quantity_rows),'[]'::jsonb),
      'bills',coalesce((select jsonb_agg(to_jsonb(bills_rows)) from bills_rows),'[]'::jsonb), 'billTotal',(select count(*) from sales_rows)
    ) into v_result;
  elsif p_section = 'inventory' then
    with stock as (
      select pr.id,pr.group_id,pr.code,pr.name,pr.unit,pr.price,
        coalesce(sum(it.quantity) filter(where it.status='available'),0)::numeric available_quantity,
        count(it.id) filter(where it.status='available')::integer stock_items,
        count(it.id) filter(where it.status='available' and it.cost is not null)::integer cost_covered_items,
        coalesce(sum(it.quantity*pr.price) filter(where it.status='available'),0)::numeric retail_value,
        coalesce(sum(it.quantity*it.cost) filter(where it.status='available' and it.cost is not null),0)::numeric recorded_cost_value
      from public.products pr left join public.inventory_items it on it.product_id=pr.id group by pr.id
    ), sold as (
      select l.product_id,sum(l.quantity)::numeric quantity_sold,sum(l.amount)::numeric net_sales
      from public.invoice_lines l join public.invoices i on i.id=l.invoice_id
      where i.status not in ('draft','cancelled') and i.billed_on between p_from and p_to group by l.product_id
    ), stock_flags as (
      select it.inventory_no,pr.code,pr.name,it.received_quantity received,
        coalesce(sum(l.quantity) filter(where i.id is not null),0)::numeric billed,it.quantity on_hand,
        round(it.quantity-round(it.received_quantity-coalesce(sum(l.quantity) filter(where i.id is not null),0),3),3) difference
      from public.inventory_items it join public.products pr on pr.id=it.product_id
      left join public.invoice_lines l on l.inventory_item_id=it.id
      left join public.invoices i on i.id=l.invoice_id and i.status<>'cancelled'
      where p_search='' or it.inventory_no ilike v_search or pr.code ilike v_search or pr.name ilike v_search
      group by it.id,pr.code,pr.name
      having round(it.quantity-round(it.received_quantity-coalesce(sum(l.quantity) filter(where i.id is not null),0),3),3)<>0
    ), rows as (
      select s.*,g.name group_name,coalesce(x.quantity_sold,0)::numeric quantity_sold,coalesce(x.net_sales,0)::numeric net_sales,
        (s.available_quantity>0 and coalesce(x.quantity_sold,0)>0 and coalesce(x.quantity_sold,0)<=1) slow_moving
      from stock s join public.product_groups g on g.id=s.group_id left join sold x on x.product_id=s.id
      where p_search='' or s.code ilike v_search or s.name ilike v_search or g.name ilike v_search
    ), page_rows as (select * from rows order by retail_value desc,name limit v_limit offset v_offset),
    group_stock as (select group_name,unit,sum(available_quantity)::numeric available_quantity,sum(retail_value)::numeric retail_value,count(*) filter(where available_quantity>0)::integer stocked_products from rows group by group_name,unit),
    top_selling as (select * from rows where quantity_sold>0 order by net_sales desc,quantity_sold desc limit 10)
    select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page_rows)) from page_rows),'[]'::jsonb),'total',(select count(*) from rows),
      'summary',jsonb_build_object('retailValue',(select coalesce(sum(retail_value),0) from stock),'productsInStock',(select count(*) from stock where available_quantity>0),
        'costCoveredItems',(select coalesce(sum(cost_covered_items),0) from stock),'stockItems',(select coalesce(sum(stock_items),0) from stock),
        'productsWithoutSales',(select count(*) from stock s where s.available_quantity>0 and not exists(select 1 from sold x where x.product_id=s.id)),
        'slowMovingProducts',(select count(*) from rows where slow_moving),'reconciliationFlags',(select count(*) from stock_flags)),
      'groups',coalesce((select jsonb_agg(to_jsonb(group_stock) order by retail_value desc) from group_stock),'[]'::jsonb),
      'topSelling',coalesce((select jsonb_agg(to_jsonb(top_selling) order by net_sales desc) from top_selling),'[]'::jsonb),
      'stockFlags',coalesce((select jsonb_agg(to_jsonb(flag_rows) order by inventory_no) from (select * from stock_flags order by inventory_no limit v_limit offset v_offset) flag_rows),'[]'::jsonb),
      'stockFlagTotal',(select count(*) from stock_flags)) into v_result;
  elsif p_section = 'stitching' then
    with orders as (
      select o.id,o.order_no,o.ordered_on,o.delivery_on,o.status,o.amount,o.customer_id,
        coalesce(c.name,'') customer_name,coalesce(sp.name,'Unspecified') garment,
        (o.status in ('PENDING','TRIAL') and o.delivery_on < p_to) overdue,
        (o.status in ('PENDING','TRIAL') and o.ordered_on < (o.created_at at time zone 'Asia/Kolkata')::date) legacy_pending
      from public.stitching_orders o join public.customers c on c.id=o.customer_id left join public.stitching_products sp on sp.id=o.stitching_product_id
    ), rows as (
      select * from orders
      where (ordered_on between p_from and p_to
        or (status in ('PENDING','TRIAL') and delivery_on <= p_to)
        or (status in ('PENDING','TRIAL') and legacy_pending))
        and (p_search='' or order_no ilike v_search or customer_name ilike v_search or garment ilike v_search)
    ), page_rows as (
      select * from rows order by ordered_on desc,order_no desc limit v_limit offset v_offset
    )
    select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page_rows)) from page_rows),'[]'::jsonb),'total',(select count(*) from rows),
      'summary',jsonb_build_object('received',(select count(*) from orders where ordered_on between p_from and p_to),
        'pending',(select count(*) from public.stitching_orders where status in ('PENDING','TRIAL')),
        'overdue',(select count(*) from public.stitching_orders where status in ('PENDING','TRIAL') and delivery_on < p_to),
        'ready',(select count(*) from public.stitching_orders where status='READY'),
        'delivered',(select count(*) from public.stitching_orders where status in ('DELIVERED','COMPLETED') and ordered_on between p_from and p_to),
        'legacyPending',(select count(*) from public.stitching_orders where status in ('PENDING','TRIAL') and ordered_on < (created_at at time zone 'Asia/Kolkata')::date)),
      'garments',coalesce((select jsonb_agg(jsonb_build_object('garment',garment,'received',received,'pending',pending,'overdue',overdue,'ready',ready,'delivered',delivered) order by received desc)
        from (select garment,count(*) filter(where ordered_on between p_from and p_to)::integer received,count(*) filter(where status in ('PENDING','TRIAL'))::integer pending,count(*) filter(where overdue)::integer overdue,count(*) filter(where status='READY')::integer ready,count(*) filter(where status in ('DELIVERED','COMPLETED') and ordered_on between p_from and p_to)::integer delivered from orders group by garment) g),'[]'::jsonb)
    ) into v_result;
  else
    raise exception 'Unknown analytics section';
  end if;
  return coalesce(v_result, '{}'::jsonb);
end;
$function$;
