begin;
create function public.shop_adjust_stock(
  p_id uuid, p_expected numeric, p_quantity numeric, p_status text, p_actor uuid
) returns setof public.inventory_items language plpgsql security invoker set search_path = '' as $$
declare
  stock public.inventory_items%rowtype;
  unit_name text;
  target_quantity numeric;
  target_status text;
begin
  select * into stock from public.inventory_items where id = p_id for update;
  if not found or stock.quantity is distinct from p_expected then
    raise sqlstate 'PT409' using message = 'Stock changed. Reload and check it again.';
  end if;
  if stock.status = 'retired' or p_status not in ('available','sold') then
    raise sqlstate 'PT409' using message = 'This stock status cannot be changed here.';
  end if;
  select unit into strict unit_name from public.products where id = stock.product_id;
  target_quantity := case when p_status = 'sold' then 0 else coalesce(p_quantity,stock.quantity) end;
  target_status := case when target_quantity = 0 then 'sold' else 'available' end;
  if target_quantity < 0 or target_quantity > stock.received_quantity
    or target_quantity <> round(target_quantity,3)
    or (unit_name = 'NO' and target_quantity <> trunc(target_quantity)) then
    raise sqlstate 'PT409' using message = 'Quantity must be within the received stock. Check the receipt.';
  end if;
  if target_quantity > 0 and unit_name = 'NO' and not public.shop_is_shared_lot(stock.inventory_no)
    and exists (
      select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
      where b.status <> 'cancelled' and (l.inventory_item_id = stock.id or
        (l.inventory_item_id is null and upper(btrim(l.inventory_no)) = upper(btrim(stock.inventory_no))))
    ) then
    raise sqlstate 'PT409' using message = 'This piece is on a bill. Check the bill before changing stock.';
  end if;
  return query update public.inventory_items set quantity = target_quantity, status = target_status,
    stock_verified_quantity = target_quantity, stock_verified_at = now()
    where id = p_id returning *;
  insert into public.shop_audit(actor_id,action,record_table,record_id,detail)
  values(p_actor,'adjust_stock','inventory_items',p_id,jsonb_build_object(
    'previous_quantity',stock.quantity,'quantity',target_quantity,'previous_status',stock.status,'status',target_status
  ));
end;
$$;
revoke all on function public.shop_adjust_stock(uuid,numeric,numeric,text,uuid) from public, anon, authenticated;
grant execute on function public.shop_adjust_stock(uuid,numeric,numeric,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
