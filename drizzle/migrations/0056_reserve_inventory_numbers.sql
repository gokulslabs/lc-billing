begin;
set local lock_timeout = '5s';

-- Preserve issued numbers when a stock row is deleted or renumbered.
lock table public.inventory_items in share row exclusive mode;

create table public.inventory_number_reservations (
  number text primary key check (number <> '' and number = upper(btrim(number)))
);
alter table public.inventory_number_reservations enable row level security;
revoke all on public.inventory_number_reservations from public, anon, authenticated, service_role;

insert into public.inventory_number_reservations(number)
select distinct upper(btrim(n)) from (
  select inventory_no n from public.inventory_items
  union all select inventory_no from public.invoice_lines
  union all select inventory_no from public.invoice_item_returns
) history where nullif(btrim(n), '') is not null;

create function public.shop_reserve_inventory_number()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  n text := upper(btrim(new.inventory_no));
begin
  if tg_op = 'UPDATE' and n is not distinct from upper(btrim(old.inventory_no)) then
    return new;
  end if;
  if n is null or n = '' or n ~ '^(IN)?0+$' then
    raise sqlstate 'PT409' using message = 'Enter a valid inventory number.';
  end if;
  -- A legacy receipt may cover numbers that never had individual stock rows.
  if exists (
    select 1 from public.legacy_purchase_receipts r
    where upper(btrim(r.first_inventory_no)) <= n
      and upper(btrim(r.last_inventory_no)) >= n
      and length(btrim(r.first_inventory_no)) = length(n)
      and length(btrim(r.last_inventory_no)) = length(n)
      and upper(btrim(r.first_inventory_no)) ~ '^[^0-9]*[0-9]+$'
      and upper(btrim(r.last_inventory_no)) ~ '^[^0-9]*[0-9]+$'
      and upper(btrim(r.first_inventory_no)) !~ '^[^0-9]*0+$'
      and regexp_replace(upper(btrim(r.first_inventory_no)), '[0-9]+$', '')
        = regexp_replace(n, '[0-9]+$', '')
      and regexp_replace(upper(btrim(r.last_inventory_no)), '[0-9]+$', '')
        = regexp_replace(n, '[0-9]+$', '')
  ) then
    raise unique_violation using message = 'This inventory number belongs to a previous receipt.';
  end if;
  insert into public.inventory_number_reservations(number) values (n)
    on conflict do nothing;
  if not found then
    raise unique_violation using message = 'This inventory number has already been used.';
  end if;
  return new;
end;
$$;
revoke all on function public.shop_reserve_inventory_number() from public, anon, authenticated, service_role;
create trigger stock_number_reservation
before insert or update of inventory_no on public.inventory_items
for each row execute function public.shop_reserve_inventory_number();

-- Skip previously issued numbers while allocating, including historical ranges.
create or replace function public.shop_add_stock(
  p_product_id uuid, p_count integer, p_quantity numeric, p_cost numeric,
  p_supplier_name text, p_supplier_bill_no text
)
returns table (id uuid, inventory_no text, product_id uuid, quantity numeric, status text)
language plpgsql security invoker set search_path = '' as $$
declare
  next_number bigint;
  label_prefix text;
  label_digits integer;
  added integer := 0;
  attempts integer := 0;
begin
  if p_count is null or p_count not between 1 and 200 then
    raise exception 'Invalid inventory label count';
  end if;
  while added < p_count loop
    attempts := attempts + 1;
    if attempts > 10200 then
      raise sqlstate 'PT409' using message = 'Could not allocate unused inventory numbers. Ask an administrator to check the counter.';
    end if;
    update public.inventory_number_counter as c set last_number = c.last_number + 1
    where singleton returning c.last_number, c.prefix, c.digits
    into strict next_number, label_prefix, label_digits;
    begin
      return query
        insert into public.inventory_items as i (
          inventory_no, product_id, quantity, received_quantity, status,
          cost, supplier_name, supplier_bill_no
        ) values (
          label_prefix || lpad(next_number::text, greatest(label_digits, length(next_number::text)), '0'),
          p_product_id, p_quantity, p_quantity, 'available', p_cost, p_supplier_name, p_supplier_bill_no
        ) returning i.id, i.inventory_no, i.product_id, i.quantity, i.status;
      added := added + 1;
    exception when unique_violation then
      -- The counter stays advanced when a historical number is skipped.
      null;
    end;
  end loop;
end;
$$;
revoke all on function public.shop_add_stock(uuid,integer,numeric,numeric,text,text)
from public, anon, authenticated;
grant execute on function public.shop_add_stock(uuid,integer,numeric,numeric,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
