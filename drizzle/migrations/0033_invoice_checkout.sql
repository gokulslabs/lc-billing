begin;

alter table public.customers
  add column is_walk_in boolean not null default false,
  add constraint customers_walk_in_is_anonymous check (
    not is_walk_in or (name = 'Walk-in customer' and phone is null
      and address is null and book_no is null)
  );
create unique index customers_one_walk_in on public.customers (is_walk_in) where is_walk_in;

create function public.shop_checkout_invoice(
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
