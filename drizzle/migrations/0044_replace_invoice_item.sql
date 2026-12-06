begin;

create function public.shop_replace_invoice_item(
  p_key text, p_hash text, p_actor uuid, p_invoice_id uuid, p_customer_id uuid,
  p_line_id uuid, p_expected_quantity numeric, p_expected_amount numeric, p_replacement jsonb
)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  old_stock uuid;
  new_stock uuid := (p_replacement ->> 'stock_id')::uuid;
  replacement_quantity numeric := (p_replacement ->> 'quantity')::numeric;
  new_line uuid;
  item record;
begin
  if public.shop_operation_state(p_key, p_hash) = 'replay' then
    select result_id into new_line from public.shop_operations
    where idempotency_key = p_key and operation = 'replace_invoice_item';
    if new_line is null then
      raise sqlstate 'PT409' using message = 'This operation reference is already in use.';
    end if;
    return new_line;
  end if;

  perform 1 from public.invoices i join public.customers c on c.id = i.customer_id
  where i.id = p_invoice_id and i.customer_id = p_customer_id
    and i.status in ('open', 'partial', 'paid') and upper(btrim(c.name)) <> 'NOT RECORDED'
  for update of i;
  if not found then raise sqlstate 'PT409' using message = 'The invoice or customer changed. Reload and try again.'; end if;

  select inventory_item_id into old_stock from public.invoice_lines
  where id = p_line_id and invoice_id = p_invoice_id and stitching_order_id is null
    and quantity = p_expected_quantity and amount = p_expected_amount
  for update;
  if old_stock is null then
    raise sqlstate 'PT409' using message = 'The original item changed or has no linked stock. Reload the invoice.';
  end if;
  if old_stock = new_stock then
    raise sqlstate 'PT409' using message = 'Scan a different inventory number for the replacement.';
  end if;

  -- Take both stock locks in the same order for simultaneous exchanges.
  perform 1 from public.inventory_items where id in (old_stock, new_stock) order by id for update;
  select s.product_id, s.inventory_no, s.quantity, s.status, p.unit, p.price into item
  from public.inventory_items s join public.products p on p.id = s.product_id
  where s.id = new_stock for share of p;
  if not found or item.status <> 'available' or item.quantity < replacement_quantity then
    raise sqlstate 'PT409' using message = 'The replacement stock is unavailable. Scan another item.';
  end if;
  if item.product_id <> (p_replacement ->> 'product_id')::uuid
    or item.price <> (p_replacement ->> 'catalogue_rate')::numeric then
    raise sqlstate 'PT409' using message = 'The replacement product or price changed. Scan it again.';
  end if;
  if replacement_quantity is null or replacement_quantity <= 0
    or replacement_quantity <> round(replacement_quantity, 3)
    or (item.unit = 'NO' and replacement_quantity <> trunc(replacement_quantity)) then
    raise sqlstate 'PT409' using message = 'Check the replacement quantity.';
  end if;

  perform public.shop_return_invoice_line(p_invoice_id, p_line_id, p_expected_quantity, p_expected_amount, 0, 0);
  new_line := public.shop_add_invoice_line(
    p_invoice_id, p_customer_id, new_stock, item.product_id, item.inventory_no,
    item.quantity, replacement_quantity, (p_replacement ->> 'rate')::numeric,
    (p_replacement ->> 'amount')::numeric, item.unit = 'NO'
  );

  if (select coalesce(sum(amount), 0) from public.invoice_lines where invoice_id = p_invoice_id)
    < (select coalesce(sum(amount), 0) from public.payments
       where invoice_id = p_invoice_id and mode is distinct from 'PENDING') then
    raise sqlstate 'PT409' using message = 'The replacement would leave the invoice below the amount already collected.';
  end if;

  insert into public.shop_operations
    (idempotency_key, request_hash, invoice_id, operation, result_id, result_status)
  values (p_key, p_hash, p_invoice_id, 'replace_invoice_item', new_line, 'ok');
  insert into public.shop_audit (actor_id, action, record_table, record_id, detail)
  values (p_actor, 'replace_invoice_item', 'invoices', p_invoice_id,
    jsonb_build_object('old_line_id', p_line_id, 'new_line_id', new_line,
      'returned_quantity', p_expected_quantity, 'replacement_quantity', replacement_quantity));
  return new_line;
end;
$$;

revoke all on function public.shop_replace_invoice_item(text,text,uuid,uuid,uuid,uuid,numeric,numeric,jsonb)
from public, anon, authenticated;
grant execute on function public.shop_replace_invoice_item(text,text,uuid,uuid,uuid,uuid,numeric,numeric,jsonb)
to service_role;

notify pgrst, 'reload schema';

commit;
