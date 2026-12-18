import { sql } from 'drizzle-orm'
import type { Database } from '../db/index.js'
import { productVisible } from '../catalog/routes.js'
import { HttpError } from '../http.js'

function exact(value: string) {
  const amount = Number(value)
  if (!Number.isSafeInteger(amount)) throw new Error('Customer financial total exceeds supported precision')
  return amount
}

export const reportCell = (value: unknown) => typeof value === 'number' ? value : String(value ?? '')

export function csv(rows: (string | number | null)[][]) {
  return rows.map(row => row.map(value => {
    let cell = String(value ?? '')
    if (typeof value === 'string' && /^[\s]*[=+\-@\t\r\n]/.test(cell)) cell = "'" + cell
    return '"' + cell.replaceAll('"','""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
}

export async function growthReport(db: Database, start: string, end: string) {
  if (start.startsWith('0000') || end.startsWith('0000') || start > end || Date.parse(end)-Date.parse(start)>365*86400000) {
    throw new HttpError(400,'INVALID_REPORT_RANGE','Choose a date range within one year')
  }
  const {rows:[result]}=await db.execute<{report:Record<string,unknown>}>(sql`
    with bounds as (select ${start}::date::timestamp at time zone 'Asia/Kolkata' lo,
      (${end}::date+1)::timestamp at time zone 'Asia/Kolkata' hi),
    orders_in_range as (
      select o.*, (snapshot->'totals'->>'totalPaise')::bigint as total,
        coalesce((snapshot->'totals'->>'discountPaise')::bigint,0) as discount,
        coalesce(fc.credit_paise,0) as credit,
        (o.created_at at time zone 'Asia/Kolkata')::date as day
      from customer_orders o cross join bounds left join fulfillment_credits fc on fc.order_id=o.id
      where o.created_at>=lo and o.created_at<hi),
    sales as (select * from orders_in_range where status in ('confirmed','processing')),
    trend as (select day, count(*)::int orders, sum(total+discount)::bigint as "grossPaise", sum(discount)::bigint as "discountPaise", sum(total-credit)::bigint as "netPaise" from sales group by day order by day),
    variant_totals as (select l->>'slug' product, l->>'code' variant, coalesce(l->>'collection',c.slug,'Archived or older item') collection,
      sum((l->>'quantity')::int - coalesce(refunded.units,0))::int units,
      sum((l->>'quantity')::int*(l->>'unitPaise')::bigint-coalesce((l->>'discountPaise')::bigint,0))::bigint as "bookedMerchandisePaise"
      from sales so cross join lateral jsonb_array_elements(so.snapshot->'lines') l(column_value)
      left join products p on p.slug=l->>'slug' left join collections c on c.id=p.collection_id
      left join lateral (select sum(ast.quantity)::int units from aftercare_cases ac join aftercare_stock ast on ast.case_id=ac.id
        left join order_shipments sh on sh.id=ac.shipment_id where ac.order_id=so.id and ast.sku_id=(l->>'skuId')::uuid and sh.exchange_id is null
        and ((ac.kind='cancellation' and ac.status='approved') or ((ac.kind in ('return','rto') or ac.kind='exchange' and ac.exchange_credited) and ac.status='inspected'))) refunded on true
      group by 1,2,3),
    ranked as (select * from variant_totals order by units desc, product, variant limit 250),
    product_totals as (select product,sum(units)::int units,sum("bookedMerchandisePaise")::bigint "bookedMerchandisePaise"
      from variant_totals group by product order by units desc,product limit 250),
    collection_totals as (select collection,sum(units)::int units,sum("bookedMerchandisePaise")::bigint "bookedMerchandisePaise"
      from variant_totals group by collection order by units desc,collection limit 250),
    movers as (select kind, count(*)::int operations, sum(delta)::bigint units from stock_movements,bounds where created_at>=lo and created_at<hi group by kind order by kind),
    shortages as (select s.code, s.low_stock_threshold as threshold, coalesce(sum(b.on_hand-b.reserved-b.allocated) filter(where loc.online),0)::bigint available
      from skus s join products on products.id=s.product_id join collections on collections.id=products.collection_id
      left join categories on categories.id=products.category_id left join stock_balances b on b.sku_id=s.id left join stock_locations loc on loc.id=b.location_id
      where s.active and ${productVisible} group by s.id having coalesce(sum(b.on_hand-b.reserved-b.allocated) filter(where loc.online),0)<=s.low_stock_threshold order by available,s.code limit 250),
    flows as (select coalesce(sum(collected_paise),0) collections, coalesce(sum(refunded_paise),0) refunds
      from payment_ledger,bounds where recorded_at>=lo and recorded_at<hi),
    balances as (select order_id,sum(collected_paise-refunded_paise) net from payment_ledger group by 1),
    order_balances as (select o.status,coalesce(net,0) net,case when o.status in ('cancelled','expired') then 0
      else (snapshot->'totals'->>'totalPaise')::bigint-coalesce(fc.credit_paise,0) end due
      from customer_orders o left join balances b on b.order_id=o.id left join fulfillment_credits fc on fc.order_id=o.id),
    open_balance as (select coalesce(sum(greatest(due-net,0)) filter (where status in ('confirmed','processing')),0) outstanding,
      coalesce(sum(greatest(net-due,0)),0) refund_due from order_balances),
    repeat_buyers as (select distinct o.customer_id from sales o where o.customer_id is not null and exists(
      select 1 from customer_orders h,bounds where h.customer_id=o.customer_id and h.created_at<lo and h.status in ('confirmed','processing'))),
    case_counts as (select count(distinct order_id) filter(where x.kind='return' and x.status='inspected') returns,
      count(distinct order_id) filter(where x.kind='exchange' and x.status='inspected') exchanges from aftercare_cases x join orders_in_range o on o.id=x.order_id)
    select jsonb_build_object('start',${start}::text,'end',${end}::text,'orders',(select count(*) from orders_in_range),
      'salesOrders',(select count(*) from sales),'grossPaise',(select coalesce(sum(total+discount),0) from sales),
      'discountPaise',(select coalesce(sum(discount),0) from sales),
      'netPaise',(select coalesce(sum(total-credit),0) from sales),'averagePaise',(select coalesce(round(avg(total-credit)),0) from sales),
      'collectionsPaise',collections,'refundsPaise',refunds,'outstandingPaise',outstanding,'refundDuePaise',refund_due,
      'cancelled',(select count(*) from orders_in_range o where o.status='cancelled' or exists(select 1 from aftercare_cases c where c.order_id=o.id and c.kind='cancellation' and c.status='approved')),
      'returns',returns,'exchanges',exchanges,'returningCustomers',(select count(*) from repeat_buyers),
      'newCustomers',(select count(distinct customer_id) from sales where customer_id not in(select customer_id from repeat_buyers)),
      'trend',coalesce((select jsonb_agg(t) from trend t),'[]'),'ranked',coalesce((select jsonb_agg(r) from ranked r),'[]'),
      'products',coalesce((select jsonb_agg(p) from product_totals p),'[]'),'collections',coalesce((select jsonb_agg(c) from collection_totals c),'[]'),
      'inventory',coalesce((select jsonb_agg(i) from shortages i),'[]'),'movements',coalesce((select jsonb_agg(m) from movers m),'[]')) as report
    from flows,open_balance,case_counts`)
  return result.report
}

export async function customerDirectory(db:Database, search:string, offset:number, limit:number, filter:'all'|'buyers'|'new') {
  const {rows}=await db.execute<{id:string;name:string;email:string;phone:string;createdAt:string;orders:number;lifetimePaise:string}>(sql`
    select u.id, u.full_name as name, u.email, u.phone, u.created_at as "createdAt", count(distinct o.id)::int as orders,
      coalesce(sum(l.collected_paise-l.refunded_paise),0)::bigint as "lifetimePaise"
    from customer_users u left join customer_orders o on o.customer_id=u.id left join payment_ledger l on l.order_id=o.id
    where (${search}='' or strpos(lower(u.full_name),lower(${search}))>0 or strpos(u.email,lower(${search}))>0 or strpos(u.phone,${search})>0)
    and (${filter}='all' or (${filter}='buyers' and o.id is not null) or (${filter}='new' and o.id is null))
    group by u.id order by u.created_at desc,u.id limit ${limit} offset ${offset}`)
  return rows.map(row => ({ ...row, lifetimePaise: exact(row.lifetimePaise) }))
}

export async function customerHistory(db:Database, id:string, offset:number) {
  const {rows}=await db.execute<{reference:string;status:string;createdAt:string;totalPaise:string;netPaise:string;refundPaise:string;collectedPaise:string;returns:number;exchanges:number}>(sql`
    select o.reference,o.status,o.created_at as "createdAt",(o.snapshot->'totals'->>'totalPaise')::bigint as "totalPaise",
      coalesce(l.collected-l.refunded,0)::bigint as "netPaise",coalesce(l.collected,0)::bigint as "collectedPaise",
      coalesce(l.refunded,0)::bigint as "refundPaise",coalesce(c.returns,0)::int as returns,coalesce(c.exchanges,0)::int as exchanges
    from customer_orders o left join lateral (select sum(collected_paise) collected,sum(refunded_paise) refunded from payment_ledger where order_id=o.id) l on true
    left join lateral (select count(*) filter(where kind='return') returns,count(*) filter(where kind='exchange') exchanges from aftercare_cases where order_id=o.id) c on true
    where o.customer_id=${id} order by o.created_at desc,o.reference limit 26 offset ${offset}`)
  return rows.map(row => ({ ...row, totalPaise: exact(row.totalPaise), netPaise: exact(row.netPaise),
    collectedPaise: exact(row.collectedPaise), refundPaise: exact(row.refundPaise) }))
}
