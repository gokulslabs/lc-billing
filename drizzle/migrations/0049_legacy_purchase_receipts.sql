begin;

-- Historical receipts preserve source dates and batches independently of on-hand stock.
create table public.legacy_purchase_receipts (
  legacy_id bigint primary key check (legacy_id > 0),
  purchased_on date not null,
  product_code text not null,
  group_name text not null,
  product_name text not null,
  quantity numeric(12,3) not null check (quantity >= 0),
  unit text not null check (unit in ('NO', 'MT')),
  first_inventory_no text not null,
  last_inventory_no text not null
);

create index legacy_purchase_receipts_date_idx
  on public.legacy_purchase_receipts (purchased_on, legacy_id);

alter table public.legacy_purchase_receipts enable row level security;
revoke all on public.legacy_purchase_receipts from anon, authenticated;
grant select, insert, update on public.legacy_purchase_receipts to service_role;

commit;
