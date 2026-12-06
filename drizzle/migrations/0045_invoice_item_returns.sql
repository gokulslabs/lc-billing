begin;

create table public.invoice_item_returns (
  id uuid primary key default gen_random_uuid(),
  returned_at timestamptz not null default now(),
  returned_on date not null default ((now() at time zone 'Asia/Kolkata')::date),
  invoice_id uuid not null,
  bill_no text not null,
  customer_name text not null,
  inventory_no text not null,
  product_code text not null,
  product_name text not null,
  unit text not null check (unit in ('NO', 'MT')),
  returned_quantity numeric(12,3) not null check (returned_quantity > 0),
  line_value_removed numeric(12,2) not null check (line_value_removed >= 0)
);

create index invoice_item_returns_report_idx
  on public.invoice_item_returns (returned_on desc, returned_at desc, id desc);

alter table public.invoice_item_returns enable row level security;
revoke all on public.invoice_item_returns from public, anon, authenticated, service_role;
grant select, insert on public.invoice_item_returns to service_role;

create or replace function public.shop_return_invoice_line(
  p_invoice_id uuid, p_line_id uuid, p_expected_quantity numeric, p_expected_amount numeric,
  p_new_quantity numeric, p_new_amount numeric
)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  item public.invoice_lines%rowtype;
begin
  perform 1 from public.invoices where id = p_invoice_id and status <> 'cancelled' for update;
  if not found then raise sqlstate 'PT409' using message = 'Bill changed. Reload and try again.'; end if;

  select * into item from public.invoice_lines
  where id = p_line_id and invoice_id = p_invoice_id and quantity = p_expected_quantity
    and amount = p_expected_amount for update;
  if not found then raise sqlstate 'PT409' using message = 'Bill line changed. Reload and try again.'; end if;

  if item.inventory_item_id is not null then
    update public.inventory_items
    set quantity = quantity + p_expected_quantity - p_new_quantity, status = 'available'
    where id = item.inventory_item_id;
    if not found then raise exception 'Could not restore stock for the return.'; end if;
  end if;

  -- Preserve the line details even when a full return deletes the line.
  insert into public.invoice_item_returns (
    invoice_id, bill_no, customer_name, inventory_no, product_code, product_name,
    unit, returned_quantity, line_value_removed
  )
  select i.id, i.bill_no, c.name, item.inventory_no,
    coalesce(item.product_code, p.code), coalesce(item.product_name, p.name), p.unit,
    item.quantity - p_new_quantity, item.amount - p_new_amount
  from public.invoices i
  join public.customers c on c.id = i.customer_id
  join public.products p on p.id = item.product_id
  where i.id = p_invoice_id and i.status <> 'draft' and item.stitching_order_id is null;

  if p_new_quantity = 0 then
    delete from public.invoice_lines where id = p_line_id;
  else
    update public.invoice_lines set quantity = p_new_quantity, amount = p_new_amount where id = p_line_id;
  end if;
  perform public.shop_refresh_invoice_status(p_invoice_id);
end;
$$;

notify pgrst, 'reload schema';

commit;
