begin;
set local lock_timeout = '5s';

-- Only the starting barcodes identified in the 13 December overlap audit.
create function public.shop_keeps_lot_barcode(p_number text) returns boolean
language sql immutable strict set search_path='' as $$
  select p_number in (
    'IN0014503', 'IN0017390', 'IN0017418', 'IN0017463',
    'IN0017485', 'IN0017566', 'IN0017688', 'IN0019422',
    'IN0019701', 'IN0019853', 'IN0019860', 'IN0019870',
    'IN0019875', 'IN0019876', 'IN0020803', 'IN0020805',
    'IN0020806'
);
$$;


create or replace function public.shop_stock_identity() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and (old.inventory_no,old.product_id,old.receipt_batch)
    is distinct from (new.inventory_no,new.product_id,new.receipt_batch) then
    raise sqlstate 'PT409' using message='Stock numbers and their products cannot be reassigned.';
 end if;
 if tg_op='UPDATE' and (old.status='retired' or
   (old.source_stock_id is distinct from new.source_stock_id and current_user='service_role')) then
   raise sqlstate 'PT409' using message='Retired numbers and label history are protected.';
 end if;
 if new.inventory_no ~* '^\s*(IN)?0+\s*$' or btrim(new.inventory_no)='' then
    raise sqlstate 'PT409' using message='Invalid inventory number.';
 end if;
 if tg_op='UPDATE' and current_user='service_role' and
   (new.quantity,new.status) is distinct from (old.quantity,old.status)
   and ((new.status='available')<>(new.quantity>0) or new.quantity>new.received_quantity or
    (not public.shop_keeps_lot_barcode(new.inventory_no) and new.quantity>1 and exists(select 1 from public.products where id=new.product_id and unit='NO'))) then
    raise sqlstate 'PT409' using message='Check the original receipt, unit and remaining quantity before updating stock.';
 end if;
 if new.receipt_batch is not null and
   (new.quantity>new.received_quantity or
   (new.status='available')<>(new.quantity>0) or
   (exists(select 1 from public.products where id=new.product_id and unit='NO') and
   (new.quantity<>trunc(new.quantity) or new.received_quantity<>trunc(new.received_quantity)
     or (not public.shop_keeps_lot_barcode(new.inventory_no) and (new.received_quantity<>1 or new.quantity not in (0,1)))))) then
   raise sqlstate 'PT409' using message='Check the stock quantity and status. Each piece needs its own number.';
 end if;
 return new;
end $$;

create or replace function public.shop_barcode_check(s public.inventory_items, remaining numeric)
returns void language plpgsql set search_path='' as $$
declare
 u text;
 billed numeric;
 mismatch boolean;
begin
 if exists(select 1 from public.barcode_reviews where stock_id=s.id and reviewed_at is null) then
   raise sqlstate 'PT409' using message=s.inventory_no||' needs a label and receipt check in Inventory.';
 end if;
 select unit into u from public.products where id=s.product_id;
 select coalesce(sum(l.quantity),0),bool_or(l.product_id<>s.product_id or
  (l.inventory_item_id is not null and l.inventory_item_id<>s.id) or upper(btrim(l.inventory_no))<>s.inventory_no)
 into billed,mismatch from public.invoice_lines l join public.invoices b on b.id=l.invoice_id
 where (l.inventory_item_id=s.id or upper(btrim(l.inventory_no))=s.inventory_no)
 and b.status<>'cancelled' and l.stitching_order_id is null;
 if s.received_quantity<=0 or mismatch or (u='NO' and (remaining<>trunc(remaining) or
     (not public.shop_keeps_lot_barcode(s.inventory_no) and (billed>0 or remaining<>1)))) or
   (s.received_quantity>0 and billed+remaining>s.received_quantity) then
  raise sqlstate 'PT409' using message=s.inventory_no||' conflicts with stock or billing history. Check the original bill.';
 end if;
end $$;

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

  if p_is_piece and not public.shop_keeps_lot_barcode(p_inventory_no) and exists (
    select 1 from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
    where l.inventory_item_id = p_stock_id and b.status <> 'cancelled'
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

create or replace function public.shop_review_label(p_id uuid,p_actor uuid,p_evidence text,p_count numeric,p_split boolean)
returns text[] language plpgsql security definer set search_path='' as $$
declare
 s public.inventory_items;
 u text;
 numbers text[]:='{}';
begin
 if not exists(select 1 from public.user_roles where user_id=p_actor and role='admin' and login_enabled)
    or coalesce(length(btrim(p_evidence)),0) not between 8 and 250 then
   raise sqlstate 'PT409' using message='An administrator must record the receipt and physical check.';
 end if;
 select * into strict s from public.inventory_items where id=p_id for update;
 select unit into u from public.products where id=s.product_id;
 if s.quantity is distinct from p_count or p_count<=0 or s.status<>'available' or
   not exists(select 1 from public.barcode_reviews where stock_id=s.id and reviewed_at is null) then
   raise sqlstate 'PT409' using message='Review changed or stock unavailable. Refresh and verify the count.';
 end if;
 if p_split and public.shop_keeps_lot_barcode(s.inventory_no) then
   raise sqlstate 'PT409' using message='Verify this lot under its existing barcode.';
 end if;
 if p_split then
   if u<>'NO' or s.quantity not between 2 and 200 or s.quantity<>trunc(s.quantity)
      or s.quantity<>s.received_quantity or exists(select 1 from public.invoice_lines
         where inventory_item_id=s.id or upper(btrim(inventory_no))=s.inventory_no) then
     raise sqlstate 'PT409' using message='Only intact, unbilled piece lots can be split.';
   end if;
   select array_agg(inventory_no order by inventory_no) into numbers from public.shop_add_stock(
     s.product_id,s.quantity::integer,1,s.cost,s.supplier_name,s.supplier_bill_no);
   update public.inventory_items set source_stock_id=s.id,created_at=s.created_at where inventory_no=any(numbers);
   update public.inventory_items set quantity=0,status='retired',received_quantity=0 where id=s.id;
 elsif u='NO' and not public.shop_keeps_lot_barcode(s.inventory_no) and s.quantity<>1 then
   raise sqlstate 'PT409' using message='Count and split this lot before printing.';
 end if;
 update public.barcode_reviews set reviewed_by=p_actor,evidence=p_evidence,reviewed_at=now() where stock_id=s.id;
 insert into public.shop_audit(actor_id,action,record_table,record_id,detail)
 values(p_actor,'label_review','inventory_items',s.id,jsonb_build_object('number',s.inventory_no,'evidence',p_evidence,
 'original_received',s.received_quantity,'quantity',s.quantity,'replacement_numbers',numbers));
 return case when public.shop_keeps_lot_barcode(s.inventory_no) then array[s.inventory_no] else numbers end;
end $$;

create or replace view public.shop_stock_checks with (security_invoker=true) as
with billed as (
 select coalesce(l.inventory_item_id,t.id) stock_id,sum(l.quantity) qty,
 string_agg(distinct b.bill_no,', ' order by b.bill_no) bills,
 bool_or(l.product_id<>coalesce(t.product_id,l.product_id) or
 (l.inventory_item_id is not null and t.id is distinct from l.inventory_item_id)) wrong
 from public.invoice_lines l join public.invoices b on b.id=l.invoice_id and b.status<>'cancelled'
 left join public.inventory_items t on t.inventory_no=upper(btrim(l.inventory_no))
 where l.stitching_order_id is null group by 1
)
select s.id,s.inventory_no,p.code,p.unit,s.status,s.quantity,s.received_quantity,
 coalesce(b.qty,0) billed,b.bills,case when public.shop_keeps_lot_barcode(s.inventory_no) then replace(r.reason,'Count and split individual pieces','Verify stock lot and existing barcode') else r.reason end review,
 concat_ws(' · ',case when public.shop_keeps_lot_barcode(s.inventory_no) then replace(r.reason,'Count and split individual pieces','Verify stock lot and existing barcode') else r.reason end,'Possible old sticker from '||e.origins,
 case when (s.quantity>0)<>(s.status='available') then 'Status and quantity disagree' end,
 case when b.wrong then 'Bill and stock identity differ' end,
 case when s.quantity+b.qty<>s.received_quantity or (b.qty is null and s.quantity<>s.received_quantity)
 then 'Received less billed differs from stock' end,
 case when p.unit='NO' and s.quantity>0 and b.qty>0 and not public.shop_keeps_lot_barcode(s.inventory_no) then 'Piece already billed' end
 ) issue, public.shop_keeps_lot_barcode(s.inventory_no) as keep_lot_barcode
from public.inventory_items s join public.products p on p.id=s.product_id
left join billed b on b.stock_id=s.id
left join public.barcode_exposure e on e.id=s.id
left join public.barcode_reviews r on r.stock_id=s.id and r.reviewed_at is null;

notify pgrst, 'reload schema';
commit;
