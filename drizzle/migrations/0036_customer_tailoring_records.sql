begin;

alter table public.stitching_orders
  add column customer_record boolean not null default false,
  add column wearer text,
  add column garment_category text check (garment_category in ('Women', 'Men', 'Other')),
  add column design_details text,
  add column garment_size text,
  add column tailoring_notes text,
  add column other_measurements text;

-- 0034 leaves pre-workflow records with no verified billing link.
-- Keep the original customer, dates, references and measurements intact.
update public.stitching_orders set customer_record = true where not checkout_billable;

create function public.shop_protect_customer_tailoring_record()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if old.customer_record then
    raise sqlstate 'PT409' using message = 'This is a customer tailoring record. Start a new order to track work.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger protect_customer_tailoring_record
  before update or delete on public.stitching_orders
  for each row execute function public.shop_protect_customer_tailoring_record();

create function public.shop_save_tailoring_order(p_id uuid, p_order jsonb, p_measurements jsonb)
returns uuid language plpgsql security invoker set search_path = ''
as $$
declare
  saved_id uuid;
begin
  if p_order ? 'tailor_id' then
    saved_id := public.shop_save_stitching_assignment(p_id, p_order, p_measurements);
  else
    saved_id := public.shop_save_stitching_order(p_id, p_order, p_measurements);
  end if;
  update public.stitching_orders set
    wearer = case when p_order ? 'wearer' then p_order ->> 'wearer' else wearer end,
    garment_category = case when p_order ? 'garment_category' then p_order ->> 'garment_category' else garment_category end,
    design_details = case when p_order ? 'design_details' then p_order ->> 'design_details' else design_details end,
    garment_size = case when p_order ? 'garment_size' then p_order ->> 'garment_size' else garment_size end,
    tailoring_notes = case when p_order ? 'tailoring_notes' then p_order ->> 'tailoring_notes' else tailoring_notes end,
    other_measurements = case when p_order ? 'other_measurements' then p_order ->> 'other_measurements' else other_measurements end
  where id = saved_id;
  return saved_id;
end;
$$;

revoke all on function public.shop_save_tailoring_order(uuid, jsonb, jsonb)
from public, anon, authenticated;
grant execute on function public.shop_save_tailoring_order(uuid, jsonb, jsonb) to service_role;

create or replace function public.shop_stitching_board(p_today date)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
with base as (
  select o.id, o.order_no, o.customer_id, coalesce(c.name, '') as customer_name,
    coalesce(c.phone, '') as customer_phone,
    coalesce(o.stitching_product_id::text, '') as product_id,
    coalesce(sp.name, '') as product_name,
    o.bag_no, o.ordered_on, o.delivery_on, o.status, o.amount,
    o.description, o.processes
  from public.stitching_orders o
  left join public.customers c on c.id = o.customer_id
  left join public.stitching_products sp on sp.id = o.stitching_product_id
  where not o.customer_record
), bucketed as (
  select 'overdue'::text as bucket, * from base
  where status in ('PENDING', 'TRIAL') and delivery_on < p_today
  union all
  select 'today'::text as bucket, * from base
  where status in ('PENDING', 'TRIAL') and delivery_on = p_today
  union all
  select 'week'::text as bucket, * from base
  where status in ('PENDING', 'TRIAL') and delivery_on > p_today and delivery_on <= p_today + 7
  union all
  select 'ready'::text as bucket, * from base where status = 'READY'
), ranked as (
  select *, row_number() over (
    partition by bucket
    order by case when bucket = 'ready' then ordered_on end desc,
      case when bucket <> 'ready' then delivery_on end asc nulls last,
      order_no asc, id asc
  ) as row_num, count(*) over (partition by bucket) as total
  from bucketed
), reports as (
  select bucket, jsonb_build_object(
    'orders', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'orderNo', order_no, 'customerId', customer_id,
      'customerName', customer_name, 'customerPhone', customer_phone,
      'productId', product_id, 'productName', product_name,
      'bagNo', bag_no, 'orderedOn', ordered_on, 'deliveryOn', delivery_on,
      'status', status, 'amount', amount, 'description', description,
      'processes', processes, 'measurements', '[]'::jsonb
    ) order by row_num) filter (where row_num <= 8), '[]'::jsonb),
    'total', max(total)
  ) as report
  from ranked
  group by bucket
)
select jsonb_build_object(
  'overdue', coalesce((select report from reports where bucket = 'overdue'), '{"orders":[],"total":0}'::jsonb),
  'today', coalesce((select report from reports where bucket = 'today'), '{"orders":[],"total":0}'::jsonb),
  'week', coalesce((select report from reports where bucket = 'week'), '{"orders":[],"total":0}'::jsonb),
  'ready', coalesce((select report from reports where bucket = 'ready'), '{"orders":[],"total":0}'::jsonb)
);
$$;

notify pgrst, 'reload schema';

commit;
