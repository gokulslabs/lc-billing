begin;

create function public.shop_edit_invoice_line_price(
  p_key text, p_hash text, p_actor uuid, p_invoice_id uuid, p_line_id uuid,
  p_expected_quantity numeric, p_expected_rate numeric, p_expected_amount numeric,
  p_rate numeric, p_discount numeric
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  original public.invoice_lines;
  gross numeric;
  new_amount numeric;
  new_total numeric;
  settled numeric;
begin
  if public.shop_operation_state(p_key, p_hash) = 'replay' then
    return (select result_id from public.shop_operations
      where idempotency_key = p_key and operation = 'edit_invoice_line_price');
  end if;
  perform 1 from public.invoices where id = p_invoice_id
    and status in ('open', 'partial', 'paid') for update;
  if not found then
    raise sqlstate 'PT409' using message = 'This bill cannot be edited.';
  end if;
  select * into original from public.invoice_lines
  where id = p_line_id and invoice_id = p_invoice_id
    and inventory_item_id is not null and stitching_order_id is null
  for update;
  if not found or original.quantity <> p_expected_quantity
    or original.rate <> p_expected_rate or original.amount <> p_expected_amount then
    raise sqlstate 'PT409' using message = 'This item changed. Reload the invoice and try again.';
  end if;
  if p_rate is null or p_discount is null or p_rate < 0 or p_rate > 9999999
    or p_rate <> round(p_rate, 2) or p_discount <> round(p_discount, 2) then
    raise sqlstate 'PT409' using message = 'Enter a valid rate and discount.';
  end if;
  gross := round(original.quantity * p_rate, 2);
  if p_discount < 0 or p_discount > gross then
    raise sqlstate 'PT409' using message = 'Discount cannot exceed the item value.';
  end if;
  new_amount := gross - p_discount;
  select coalesce(sum(amount), 0) - original.amount + new_amount into new_total
    from public.invoice_lines where invoice_id = p_invoice_id;
  select coalesce(sum(amount), 0) into settled from public.payments
    where invoice_id = p_invoice_id and mode is distinct from 'PENDING';
  if new_total < settled then
    raise sqlstate 'PT409' using message = 'The new total cannot be less than the amount already settled.';
  end if;
  update public.invoice_lines set rate = p_rate, amount = new_amount where id = p_line_id;
  perform public.shop_refresh_invoice_status(p_invoice_id);
  insert into public.shop_operations(idempotency_key, request_hash, invoice_id, operation, result_id, result_status)
    values (p_key, p_hash, p_invoice_id, 'edit_invoice_line_price', p_line_id, 'ok');
  insert into public.shop_audit(actor_id, action, record_table, record_id, detail)
    values (p_actor, 'edit_invoice_line_price', 'invoices', p_invoice_id,
      jsonb_build_object('line_id', p_line_id, 'old_rate', original.rate,
        'old_amount', original.amount, 'new_rate', p_rate, 'new_amount', new_amount));
  return p_line_id;
end;
$$;

revoke all on function public.shop_edit_invoice_line_price(text,text,uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric)
  from public, anon, authenticated;
grant execute on function public.shop_edit_invoice_line_price(text,text,uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric)
  to service_role;
notify pgrst, 'reload schema';
commit;
