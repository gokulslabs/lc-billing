begin;

alter table public.stitching_orders
  add column tailor_id uuid references public.employees(id) on delete set null,
  add column checkout_billable boolean not null default false;
-- Existing orders lack reliable billing links. Enable checkout for orders created after this migration.
alter table public.stitching_orders alter column checkout_billable set default true;
create index stitching_orders_tailor_idx on public.stitching_orders(tailor_id)
  where tailor_id is not null;

alter table public.invoice_lines add column stitching_order_id uuid
  references public.stitching_orders(id) on delete restrict;
alter table public.invoice_lines add constraint invoice_lines_tailoring_has_no_stock
  check (stitching_order_id is null or inventory_item_id is null);
create index invoice_lines_stitching_order_idx on public.invoice_lines(stitching_order_id)
  where stitching_order_id is not null;

-- Existing invoice/report queries use a catalogue identity for every line.
-- Keep this non-stock identity out of the inventory and product editor.
insert into public.product_groups (id, code, name)
values ('c6ee1e16-90bb-4f6a-a2f5-b854e9193676', 'TAILOR-SVC', 'Tailoring services');
alter table public.products drop constraint products_unit_check;
alter table public.products add constraint products_unit_check check (
  unit in ('NO', 'MT') or (unit = 'SERVICE' and id = '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1')
);
insert into public.products (id, group_id, code, name, unit, price)
values ('88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1', 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676',
  'TAILOR-SVC', 'Stitching service', 'SERVICE', 0);

create table public.customer_measurement_profiles (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  product_id uuid not null references public.stitching_products(id) on delete restrict,
  person_name text not null check (length(btrim(person_name)) between 1 and 80),
  measurements jsonb not null check (
    jsonb_typeof(measurements) = 'array' and jsonb_array_length(measurements) between 1 and 40
  ),
  updated_at timestamptz not null default now()
);
create unique index customer_measurement_profiles_person
  on public.customer_measurement_profiles(customer_id, product_id, lower(btrim(person_name)));
alter table public.customer_measurement_profiles enable row level security;
revoke all on public.customer_measurement_profiles from public, anon, authenticated;
grant select, insert, update, delete on public.customer_measurement_profiles to service_role;

create function public.shop_protect_billed_stitching_order()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if (old.amount, old.customer_id, old.stitching_product_id) is distinct from
     (new.amount, new.customer_id, new.stitching_product_id)
    and exists (
      select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
      where l.stitching_order_id = old.id and b.status <> 'cancelled'
    ) then
    raise sqlstate 'PT409' using message = 'This order is billed. Manage changes to the charge from its invoice.';
  end if;
  return new;
end;
$$;

create trigger protect_billed_stitching_order
  before update of amount, customer_id, stitching_product_id on public.stitching_orders
  for each row execute function public.shop_protect_billed_stitching_order();

create function public.shop_protect_tailoring_invoice_customer()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.customer_id <> old.customer_id and exists (
    select 1 from public.invoice_lines
    where invoice_id = old.id and stitching_order_id is not null
  ) then
    raise sqlstate 'PT409' using message = 'This invoice contains a tailoring order for the current customer.';
  end if;
  return new;
end;
$$;

create trigger protect_tailoring_invoice_customer
  before update of customer_id on public.invoices
  for each row execute function public.shop_protect_tailoring_invoice_customer();

create function public.shop_save_stitching_assignment(p_id uuid, p_order jsonb, p_measurements jsonb)
returns uuid language plpgsql security invoker set search_path = ''
as $$
declare
  saved_id uuid;
  assigned uuid := (p_order ->> 'tailor_id')::uuid;
begin
  if assigned is not null and not exists (
    select 1 from public.employees where id = assigned and department = 'TAILORING'
  ) then
    raise sqlstate 'PT409' using message = 'Choose a team member from the Tailoring department.';
  end if;
  saved_id := public.shop_save_stitching_order(p_id, p_order, p_measurements);
  if saved_id is not null then
    update public.stitching_orders set tailor_id = assigned where id = saved_id;
  end if;
  return saved_id;
end;
$$;

revoke all on function public.shop_save_stitching_assignment(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.shop_save_stitching_assignment(uuid, jsonb, jsonb) to service_role;

create function public.shop_stitching_billing(p_order_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'tailorId', s.tailor_id,
    'billingEnabled', s.checkout_billable,
    'bill', (
      select jsonb_build_object('id', b.id, 'billNo', b.bill_no, 'status', b.status, 'amount', l.amount)
      from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
      where l.stitching_order_id = s.id and b.status <> 'cancelled'
      limit 1
    )
  )
  from public.stitching_orders s where s.id = p_order_id;
$$;

create function public.shop_billable_stitching(p_customer_id uuid, p_query text)
returns table(id uuid, "orderNo" text, garment text, amount numeric)
language sql stable security invoker set search_path = ''
as $$
  select s.id, s.order_no, coalesce(sp.name, 'Tailoring'), s.amount
  from public.stitching_orders s
  left join public.stitching_products sp on sp.id = s.stitching_product_id
  where s.checkout_billable and s.customer_id = p_customer_id and s.amount > 0
    and (p_query = '' or position(lower(p_query) in lower(s.order_no)) > 0)
    and not exists (
      select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
      where l.stitching_order_id = s.id and b.status <> 'cancelled'
    )
  order by s.ordered_on desc, s.order_no desc, s.id
  limit 20;
$$;

revoke all on function public.shop_stitching_billing(uuid), public.shop_billable_stitching(uuid, text)
from public, anon, authenticated;
grant execute on function public.shop_stitching_billing(uuid), public.shop_billable_stitching(uuid, text)
to service_role;

create or replace function public.shop_checkout_invoice(
  p_key text, p_hash text, p_actor uuid, p_day date, p_checkout jsonb
)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  bill_id uuid;
  buyer_id uuid;
  buyer jsonb := p_checkout -> 'customer';
  item record;
  stock record;
  order_row record;
  gross numeric := 0;
  discount numeric := (p_checkout ->> 'discount')::numeric;
  net numeric;
  received numeric;
  payment_mode text := p_checkout ->> 'paymentMode';
begin
  if public.shop_operation_state(p_key, p_hash) = 'replay' then
    select result_id into bill_id from public.shop_operations
    where idempotency_key = p_key and operation = 'checkout';
    if bill_id is null then
      raise sqlstate 'PT409' using message = 'This checkout reference is already in use.';
    end if;
    return bill_id;
  end if;

  case buyer ->> 'kind'
    when 'existing' then
      select id into buyer_id from public.customers
      where id = (buyer ->> 'id')::uuid and upper(btrim(name)) <> 'NOT RECORDED';
      if buyer_id is null then
        raise sqlstate 'PT409' using message = 'This customer card is no longer available. Choose the customer again.';
      end if;
    when 'new' then
      insert into public.customers (name, phone, address)
      values (buyer ->> 'name', nullif(buyer ->> 'phone', ''), nullif(buyer ->> 'address', ''))
      returning id into buyer_id;
    when 'walk-in' then
      insert into public.customers (name, is_walk_in)
      values ('Walk-in customer', true)
      on conflict (is_walk_in) where is_walk_in do nothing
      returning id into buyer_id;
      if buyer_id is null then
        select id into buyer_id from public.customers where is_walk_in;
      end if;
    else
      raise sqlstate 'PT409' using message = 'Choose a customer or walk-in.';
  end case;

  insert into public.invoices (customer_id, billed_on, status)
  values (buyer_id, p_day, 'draft') returning id into bill_id;

  -- Take stock locks in the same order even when cashiers scan in different orders.
  for item in
    select * from jsonb_to_recordset(p_checkout -> 'lines') as x(
      "inventoryNo" text, "productId" uuid, quantity numeric, rate numeric
    ) order by "inventoryNo" collate "C"
  loop
    select i.id, i.product_id, i.quantity, i.status, p.unit, p.price into stock
    from public.inventory_items i join public.products p on p.id = i.product_id
    where i.inventory_no = item."inventoryNo"
    for update of i for share of p;

    if not found or stock.status <> 'available' or stock.quantity < item.quantity then
      raise sqlstate 'PT409' using message = format('Stock changed for %s. Remove the line and scan it again.', item."inventoryNo");
    end if;
    if stock.product_id <> item."productId" or stock.price <> item.rate then
      raise sqlstate 'PT409' using message = format('The product or rate changed for %s. Remove the line and scan it again.', item."inventoryNo");
    end if;
    if item.quantity <= 0 or item.quantity <> round(item.quantity, 3)
      or (stock.unit = 'NO' and item.quantity <> trunc(item.quantity)) then
      raise sqlstate 'PT409' using message = format('Check the quantity for %s.', item."inventoryNo");
    end if;

    perform public.shop_add_invoice_line(
      bill_id, buyer_id, stock.id, stock.product_id, item."inventoryNo", stock.quantity,
      item.quantity, stock.price, round(item.quantity * stock.price, 2), stock.unit = 'NO'
    );
    gross := gross + round(item.quantity * stock.price, 2);
  end loop;

  for item in
    select * from jsonb_to_recordset(coalesce(p_checkout -> 'tailoring', '[]'::jsonb))
      as x("orderId" uuid, rate numeric) order by "orderId"
  loop
    select s.id, s.order_no, s.customer_id, s.amount, s.checkout_billable,
      coalesce(sp.name, 'Tailoring') as garment
    into order_row
    from public.stitching_orders s
    left join public.stitching_products sp on sp.id = s.stitching_product_id
    where s.id = item."orderId" for update of s;

    if not found or order_row.customer_id <> buyer_id or not order_row.checkout_billable then
      raise sqlstate 'PT409' using message = 'This tailoring order cannot be billed for the selected customer.';
    end if;
    if order_row.amount <= 0 or order_row.amount <> item.rate then
      raise sqlstate 'PT409' using message = format('The tailoring charge changed for order %s. Remove it and add it again.', order_row.order_no);
    end if;
    if exists (
      select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
      where l.stitching_order_id = order_row.id and b.status <> 'cancelled'
    ) then
      raise sqlstate 'PT409' using message = format('Tailoring order %s is already billed.', order_row.order_no);
    end if;

    insert into public.invoice_lines (
      invoice_id, product_id, inventory_no, quantity, rate, amount,
      product_code, product_name, group_name, stitching_order_id
    ) values (
      bill_id, '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1', order_row.order_no,
      1, order_row.amount, order_row.amount, 'TAILOR-SVC',
      'Stitching · ' || order_row.garment, 'Tailoring services', order_row.id
    );
    gross := gross + order_row.amount;
  end loop;

  net := gross - discount;
  if net <> (p_checkout ->> 'total')::numeric then
    raise sqlstate 'PT409' using message = 'The invoice total changed. Review the items and discount.';
  end if;
  if public.shop_set_invoice_discount(bill_id, discount) <> 'ok' then
    raise sqlstate 'PT409' using message = 'Check the invoice items and discount.';
  end if;

  received := (p_checkout ->> 'received')::numeric;
  if received > 0 then
    if public.shop_collect_invoice(bill_id, received, p_day, payment_mode, null) <> 'ok' then
      raise sqlstate 'PT409' using message = 'Check the amount received and payment method.';
    end if;
  end if;

  insert into public.shop_operations
    (idempotency_key, request_hash, invoice_id, operation, result_id, result_status)
  values (p_key, p_hash, bill_id, 'checkout', bill_id, 'ok');
  insert into public.shop_audit (actor_id, action, record_table, record_id, detail)
  values (p_actor, 'checkout', 'invoices', bill_id,
    jsonb_build_object('net', net, 'received', received, 'payment_mode', payment_mode));

  return bill_id;
end;
$$;

revoke all on function public.shop_checkout_invoice(text, text, uuid, date, jsonb)
from public, anon, authenticated;
grant execute on function public.shop_checkout_invoice(text, text, uuid, date, jsonb),
  public.shop_operation_state(text, text)
to service_role;

notify pgrst, 'reload schema';
commit;
