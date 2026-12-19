-- Storefront names can change independently of the source Billing group.
alter table categories add column billing_group_id uuid unique;
alter table categories add column publish_with_listing boolean not null default false;
alter table collections add column publish_with_listing boolean not null default false;

create view listing_sources as
select b.*, g.id as group_id, g.name as group_name, c.slug as mapped_category
from billing_catalog b join public.products p on p.id=b.id
join public.product_groups g on g.id=p.group_id
left join categories c on c.billing_group_id=g.id;

-- Never expose costs or invoice details. Use the same eligibility gate as enrollment.
grant execute on function public.shop_is_shared_lot(text) to lc_pilot_api;
create view listing_labels as
select i.product_id,i.id,i.inventory_no,
  case when i.quantity<>1 or i.received_quantity<>1 then 'Shared or partial label · POS only'
       when i.cost is null then 'Missing purchase cost'
       when i.cost<0 then 'Invalid purchase cost'
       when eligible(i) then null
       when i.source_stock_id is not null then 'Linked legacy stock · POS only'
       when i.inventory_no !~ '^IN[0-9]{7}$' then 'Unsupported barcode format'
       when public.shop_is_shared_lot(i.inventory_no) then 'Shared lot · POS only'
       when exists(select 1 from public.inventory_items other where other.id<>i.id
         and upper(btrim(other.inventory_no))=i.inventory_no) then 'Duplicate barcode'
       when exists(select 1 from public.legacy_purchase_receipts r
         where length(btrim(r.first_inventory_no))=length(i.inventory_no)
         and length(btrim(r.last_inventory_no))=length(i.inventory_no)
         and i.inventory_no between upper(btrim(r.first_inventory_no)) and upper(btrim(r.last_inventory_no)))
         then 'Barcode overlaps a legacy receipt'
       else 'Check existing invoice or stock history'
  end as reason
from public.inventory_items i
where i.status='available' and i.quantity>0 and not exists(select 1 from shelf s where s.item_id=i.id);
grant select on listing_sources,listing_labels to lc_pilot_api;
