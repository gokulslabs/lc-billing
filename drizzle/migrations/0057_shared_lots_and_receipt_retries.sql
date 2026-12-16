begin;
create or replace function public.shop_is_shared_lot(p_number text)
returns boolean language sql immutable set search_path = '' as $$
  select upper(btrim(p_number)) = any(array['IN0014503','IN0017390','IN0017418','IN0017463','IN0017485','IN0017566','IN0017567','IN0017688','IN0019422','IN0019701','IN0019853','IN0019860','IN0019870','IN0019875','IN0019876','IN0020803','IN0020805','IN0020806']::text[]);
$$;
revoke all on function public.shop_is_shared_lot(text) from public, anon, authenticated;
grant execute on function public.shop_is_shared_lot(text) to service_role;

create or replace function public.shop_add_invoice_line(
  p_invoice_id uuid, p_customer_id uuid, p_stock_id uuid, p_product_id uuid,
  p_inventory_no text, p_expected_stock numeric, p_quantity numeric,
  p_rate numeric, p_amount numeric, p_is_piece boolean
)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  line_id uuid;
  snap_code text;
  snap_name text;
  snap_group text;
begin
  perform 1 from public.invoices
  where id = p_invoice_id and customer_id = p_customer_id and status <> 'cancelled' for update;
  if not found then raise sqlstate 'PT409' using message = 'Bill changed. Reload and try again.'; end if;

  update public.inventory_items
  set quantity = quantity - p_quantity,
      status = case when quantity > p_quantity then 'available' else 'sold' end
  where id = p_stock_id and product_id = p_product_id and inventory_no = p_inventory_no
    and status = 'available' and quantity = p_expected_stock and quantity >= p_quantity;
  if not found then raise sqlstate 'PT409' using message = 'Stock changed. Try the line again.'; end if;

  if p_is_piece and not public.shop_is_shared_lot(p_inventory_no) and exists (
    select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
    where (l.inventory_item_id = p_stock_id or (l.inventory_item_id is null and upper(btrim(l.inventory_no)) = upper(btrim(p_inventory_no)))) and b.status <> 'cancelled'
  ) then
    raise sqlstate 'PT409' using message = 'This piece is already on an active bill.';
  end if;

  select p.code, p.name, g.name into snap_code, snap_name, snap_group
  from public.products p
  join public.product_groups g on g.id = p.group_id
  where p.id = p_product_id;

  insert into public.invoice_lines (
    invoice_id, inventory_item_id, product_id, inventory_no, quantity, rate, amount,
    product_code, product_name, group_name
  )
  values (
    p_invoice_id, p_stock_id, p_product_id, p_inventory_no, p_quantity, p_rate, p_amount,
    snap_code, snap_name, snap_group
  )
  returning id into line_id;
  perform public.shop_refresh_invoice_status(p_invoice_id);
  return line_id;
end;
$$;


-- Receiving retries must return the original stock rows.
create table public.shop_stock_receipts (
  operation_key text primary key,
  request_hash text not null,
  stock_ids uuid[] not null
);
alter table public.shop_stock_receipts enable row level security;
revoke all on public.shop_stock_receipts from public, anon, authenticated;
grant select, insert on public.shop_stock_receipts to service_role;

create function public.shop_receive_stock_once(
  p_key text, p_actor uuid, p_product_id uuid, p_number text, p_count integer,
  p_quantity numeric, p_cost numeric, p_supplier text, p_bill text
) returns setof public.inventory_items language plpgsql security invoker set search_path = '' as $$
declare
  fingerprint text := md5(jsonb_build_array(p_product_id,p_number,p_count,p_quantity,p_cost,p_supplier,p_bill)::text);
  previous public.shop_stock_receipts%rowtype;
  ids uuid[];
begin
  if p_key is null or length(p_key) < 8 or p_count not between 1 and 200 or p_quantity <= 0 then
    raise sqlstate 'PT409' using message = 'Check the stock receipt details.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stock:' || p_key, 0));
  select * into previous from public.shop_stock_receipts where operation_key = p_key;
  if found then
    if previous.request_hash <> fingerprint then
      raise sqlstate 'PT409' using message = 'This receipt reference was used for different stock.';
    end if;
    return query select * from public.inventory_items where id = any(previous.stock_ids);
    return;
  end if;
  if nullif(btrim(p_number),'') is not null then
    if p_count <> 1 then raise sqlstate 'PT409' using message = 'Check the receipt count.'; end if;
    with inserted as (
      insert into public.inventory_items(inventory_no,product_id,quantity,received_quantity,status,cost,supplier_name,supplier_bill_no)
      values (upper(btrim(p_number)),p_product_id,p_quantity,p_quantity,'available',p_cost,p_supplier,p_bill)
      returning id
    ) select array_agg(id) into ids from inserted;
  else
    select array_agg(s.id) into ids from public.shop_add_stock(p_product_id,p_count,p_quantity,p_cost,p_supplier,p_bill) s;
  end if;
  insert into public.shop_stock_receipts values (p_key,fingerprint,ids);
  insert into public.shop_audit(actor_id,action,record_table,record_id,detail)
  values(p_actor,'receive_stock','inventory_items',ids[1],jsonb_build_object('count',p_count,'quantity',p_quantity));
  return query select * from public.inventory_items where id = any(ids);
end;
$$;
revoke all on function public.shop_receive_stock_once(text,uuid,uuid,text,integer,numeric,numeric,text,text) from public, anon, authenticated;
grant execute on function public.shop_receive_stock_once(text,uuid,uuid,text,integer,numeric,numeric,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
