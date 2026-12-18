create table claims (
  id bigint generated always as identity primary key,
  order_id uuid not null references customer_orders,
  item_id uuid not null references shelf,
  cost numeric not null,
  state text not null check(state in ('reserved','allocated','released','dispatched','returned','damaged','non_sellable')),
  created_at timestamptz not null default clock_timestamp(),
  shipment_id uuid references order_shipments,
  scanned_by uuid references staff_users,
  scanned_at timestamptz,
  dispatched_at timestamptz,
  case_id uuid references aftercare_cases,
  disposition text check(disposition in ('sellable','damaged','non_sellable')),
  inspected_by uuid references staff_users,
  check((scanned_at is null)=(scanned_by is null))
);
create unique index occupied_piece on claims(item_id) where state not in ('released','returned');
create index claims_order on claims(order_id);
create index claims_shipment on claims(shipment_id);
create index claims_case on claims(case_id);
-- A one-use permit, private to the transaction changing the physical row.
-- POS roles have no access. This avoids session variables and double deduction.
create table physical_writes(item_id uuid primary key, target int not null);

create function guard_piece() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare variant uuid;
begin
  select sku_id into variant from shelf where item_id=old.id;
  if not found then return new; end if;
  if (new.product_id,new.inventory_no,new.received_quantity,new.cost,new.source_stock_id)
     is distinct from (old.product_id,old.inventory_no,old.received_quantity,old.cost,old.source_stock_id)
    or not ((new.status='available' and new.quantity=1) or (new.status='sold' and new.quantity=0)) then
    raise sqlstate 'PT409' using message='Preserve the counted barcode, product, quantity and acquisition cost.';
  end if;
  if (new.quantity,new.status) is not distinct from (old.quantity,old.status) then return new; end if;
  delete from physical_writes where item_id=old.id and target=new.quantity;
  if found then return new; end if;
  if exists(select 1 from claims where item_id=old.id and state not in ('released','returned')) then
    raise sqlstate 'PT409' using message='This barcode is committed to an online order. Use a different piece.';
  end if;
  -- POS still owns its invoice and payment. Change only the web projection.
  update stock_balances set on_hand=on_hand+(new.quantity-old.quantity)::integer
    where sku_id=variant and location_id=(select id from stock_locations where code='BILLING-PILOT');
  if not found then raise sqlstate 'PT409' using message='Missing online shelf balance.'; end if;
  return new;
end $$;
create trigger billing_guard before update on public.inventory_items for each row execute function guard_piece();

create function take_pieces(ord uuid, variant uuid, loc uuid, amount integer, parcel uuid default null)
returns void language plpgsql security definer set search_path=pg_catalog,commerce,pg_temp as $$
declare taken int;
begin
  if not exists(select 1 from stock_locations where id=loc and code='BILLING-PILOT') then
    raise sqlstate 'PT409' using message='Orders require counted Billing stock.';
  end if;
  -- Web has the balance lock. A POS sale takes the piece first, then the
  -- balance. Skip locked pieces to avoid inverting that lock order.
  insert into claims(order_id,item_id,cost,state,shipment_id)
    select ord,i.id,i.cost,case when parcel is null then 'reserved' else 'allocated' end,parcel
    from shelf s join public.inventory_items i on s.item_id=i.id
    where s.sku_id=variant and eligible(i)
      and not exists(select 1 from claims c where c.item_id=i.id and c.state not in ('released','returned'))
    order by i.inventory_no limit amount for update of i skip locked;
  get diagnostics taken = row_count;
  if taken <> amount then
    raise sqlstate 'PT409' using message='A physical piece was sold or is being billed. Refresh stock.';
  end if;
end $$;

create function reserve_order() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare released int;
begin
  if tg_op='INSERT' then
    perform take_pieces(new.order_id,new.sku_id,new.location_id,new.quantity);
  elsif new.cancelled>old.cancelled then
    update claims set state='released' where id in (
      select c.id from claims c join shelf s on s.item_id=c.item_id
      where c.order_id=new.order_id and s.sku_id=new.sku_id and c.state in ('reserved','allocated')
        and c.shipment_id is null order by c.id desc limit new.cancelled-old.cancelled);
    get diagnostics released = row_count;
    if released <> new.cancelled-old.cancelled then raise sqlstate 'PT409' using message='Cancel the affected parcel first.'; end if;
  end if;
  return null;
end $$;
create trigger bind_order after insert or update of cancelled on order_stock for each row execute function reserve_order();

create function change_commitment() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  if new.inventory_state='allocated' and old.inventory_state='reserved' then
    update claims set state='allocated' where order_id=new.id and state='reserved';
  elsif new.inventory_state='released' then
    update claims set state='released' where order_id=new.id and state in ('reserved','allocated');
  end if;
  return null;
end $$;
create trigger order_commitment after update of inventory_state on customer_orders
  for each row when (old.inventory_state is distinct from new.inventory_state) execute function change_commitment();

-- Validate the final projection at commit, allowing the original Fastify
-- transaction to update balances and order lines in either statement order.
create view reconciliation as
select b.sku_id,b.location_id,b.on_hand,b.reserved,b.allocated,
  count(*) filter(where i.status='available' and i.quantity=1)::int as physical,
  count(*) filter(where c.state='reserved')::int as held,
  count(*) filter(where c.state='allocated')::int as picked
from stock_balances b left join shelf s on s.sku_id=b.sku_id
left join public.inventory_items i on i.id=s.item_id
left join claims c on c.item_id=s.item_id and c.state not in ('released','returned')
group by b.sku_id,b.location_id;
create function check_balance() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  if not exists(select 1 from reconciliation r join stock_locations l on l.id=r.location_id
    where r.sku_id=new.sku_id and r.location_id=new.location_id and l.code='BILLING-PILOT'
      and (r.on_hand,r.reserved,r.allocated)=(r.physical,r.held,r.picked)) then
    raise sqlstate 'PT409' using message='Online stock must match counted Billing pieces and commitments.';
  end if;
  return null;
end $$;
create constraint trigger balanced after insert or update on stock_balances
  deferrable initially deferred for each row execute function check_balance();
