-- One counted shelf. The commerce tables contain merchandising data, never a
-- second receipt. Membership requires an explicit scan against a Billing UUID.
insert into stock_locations(code,name,online) values ('BILLING-PILOT','Counted shelf',true);
create table listings (
  product_id uuid primary key references products,
  billing_id uuid not null unique references public.products,
  unique(product_id,billing_id)
);
alter table skus add unique(id,product_id);
create table shelf (
  item_id uuid primary key references public.inventory_items,
  billing_id uuid not null,
  product_id uuid not null,
  sku_id uuid not null,
  barcode text unique not null,
  counted_by uuid not null references staff_users,
  counted_at timestamptz not null default clock_timestamp(),
  foreign key (sku_id,product_id) references skus(id,product_id),
  foreign key (product_id,billing_id) references listings(product_id,billing_id)
);
create index shelf_sku on shelf(sku_id,item_id);

-- Explicit grants for non-admin employees. No profile or email based matching.
create table operators (
  user_id uuid primary key references public.employees,
  permission staff_role not null check(permission in ('inventory','viewer'))
);
create function billing_actor(actor uuid)
returns table(id uuid,email text,role staff_role) language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare access_role staff_role;
begin
  if public.has_role(actor,'master') or exists (
    select 1 from public.employees e where e.id=actor and e.archived_at is not null
  ) then return; end if;
  if public.has_role(actor,'admin') then access_role := 'admin';
  elsif public.has_role(actor,'staff') then
    select permission into access_role from operators where user_id=actor;
  end if;
  if access_role is null then return; end if;
  -- Non-login identity preserves existing audit FKs. Never create a password or session.
  insert into staff_users(id,email,password_hash,role,active)
    values (actor,actor::text || '@billing.invalid','disabled',access_role,false)
    on conflict on constraint staff_users_pkey do nothing;
  return query select s.id,s.email,access_role from staff_users s
    where s.id=actor and not s.active and s.email=actor::text || '@billing.invalid';
end $$;

create view billing_catalog as
select p.id,p.code,p.name,p.size_label,p.unit,round(p.price*100)::bigint as price_paise,
  l.product_id as listing_id
from public.products p left join listings l on p.id=l.billing_id where p.unit='NO';

create function eligible(i public.inventory_items) returns boolean
language sql stable security definer set search_path=pg_catalog,commerce,pg_temp as $$
  select i.status='available' and i.quantity=1 and i.received_quantity=1
    and i.cost is not null and i.cost >= 0 and i.source_stock_id is null
    and i.inventory_no ~ '^IN[0-9]{7}$' and not public.shop_is_shared_lot(i.inventory_no)
    and exists(select 1 from public.products p where p.id=i.product_id and p.unit='NO')
    and not exists(select 1 from public.inventory_items other where other.id<>i.id
      and upper(btrim(other.inventory_no))=i.inventory_no)
    and not exists(select 1 from public.legacy_purchase_receipts r
      where length(btrim(r.first_inventory_no))=length(i.inventory_no)
      and length(btrim(r.last_inventory_no))=length(i.inventory_no)
      and i.inventory_no between upper(btrim(r.first_inventory_no)) and upper(btrim(r.last_inventory_no)))
    and not exists(select 1 from public.invoice_lines line join public.invoices bill on bill.id=line.invoice_id
      where bill.status<>'cancelled' and (line.inventory_item_id=i.id or upper(btrim(line.inventory_no))=i.inventory_no))
$$;

-- Used for previews. The write path locks and rechecks every item.
create view eligible_pieces as
select i.id,i.product_id,i.inventory_no from public.inventory_items i
where eligible(i) and not exists(select 1 from shelf s where s.item_id=i.id);

create function enroll_piece(billing uuid,variant uuid,label text,actor uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog,commerce,pg_temp as $$
declare piece public.inventory_items; listing uuid; location uuid;
begin
  select product_id into strict listing from listings where billing_id=billing;
  select id into strict location from stock_locations where code='BILLING-PILOT';
  perform 1 from public.products where id=billing for share;
  select * into piece from public.inventory_items where product_id=billing and inventory_no=label for update;
  if not found or not eligible(piece) then
    raise sqlstate 'PT409' using message='Scan an eligible whole piece for this Billing product.';
  end if;
  if exists(select 1 from shelf where item_id=piece.id and sku_id=variant) then return piece.id; end if;
  insert into shelf(item_id,billing_id,product_id,sku_id,barcode,counted_by)
    values(piece.id,billing,listing,variant,label,actor);
  insert into stock_balances as b (sku_id,location_id,on_hand) values (variant,location,1)
    on conflict(sku_id,location_id) do update set on_hand=b.on_hand+1;
  return piece.id;
end $$;

-- Existing variant identifiers and product URLs stay stable. Newly created
-- storefront listings must be mapped before the transaction can commit.
create function check_listing() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  if tg_table_name='products' then
    if not exists(select 1 from listings where product_id=new.id) then
      raise sqlstate 'PT409' using message='Create the listing from Billing.';
    end if;
  elsif not exists(select 1 from shelf where sku_id=new.id and barcode=new.barcode) then
    raise sqlstate 'PT409' using message='A variant requires its own verified physical barcode.';
  end if;
  return null;
end $$;
create constraint trigger linked_product after insert on products
  deferrable initially deferred for each row execute function check_listing();
create constraint trigger linked_sku after insert or update of barcode,product_id on skus
  deferrable initially deferred for each row execute function check_listing();

create function protect_unit() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  if new.unit is distinct from old.unit and exists(select 1 from listings where billing_id=old.id) then
    raise sqlstate 'PT409' using message='This product is listed as whole pieces online.';
  end if;
  return new;
end $$;
create trigger billing_unit before update of unit on public.products for each row execute function protect_unit();
