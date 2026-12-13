begin;
set local lock_timeout='5s';
alter table public.inventory_items add column receipt_batch uuid,
  add column source_stock_id uuid references public.inventory_items(id);
create unique index inventory_normal_number on public.inventory_items(upper(btrim(inventory_no)));
create index stock_bill_number on public.invoice_lines(upper(btrim(inventory_no)));
create index barcode_audit on public.shop_audit(record_id,action,at);

-- Keep all previous numbers reserved. Only the allocator may create stock through the API.
revoke insert,delete,truncate on public.inventory_items from service_role,authenticated,anon,public;
revoke update on public.inventory_number_counter from service_role;
update public.inventory_number_counter set prefix='IN',digits=7,last_number=greatest(last_number,
  (select max(substring(n from 3)::bigint) from (
    select inventory_no n from public.inventory_items union all select inventory_no from public.invoice_lines
    union all select first_inventory_no from public.legacy_purchase_receipts
    union all select last_inventory_no from public.legacy_purchase_receipts
    union all select inventory_no from public.invoice_item_returns
  ) x where n ~ '^IN[0-9]{1,15}$'));

create function public.shop_stock_identity() returns trigger language plpgsql set search_path='' as $$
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
    (new.quantity>1 and exists(select 1 from public.products where id=new.product_id and unit='NO'))) then
    raise sqlstate 'PT409' using message='Check the original receipt, unit and remaining quantity before updating stock.';
 end if;
 if new.receipt_batch is not null and
   (new.quantity>new.received_quantity or
   (new.status='available')<>(new.quantity>0) or
   (exists(select 1 from public.products where id=new.product_id and unit='NO') and
   (new.received_quantity<>1 or new.quantity not in (0,1)))) then
   raise sqlstate 'PT409' using message='Check the stock quantity and status. Each piece needs its own number.';
 end if;
 return new;
end $$;
create trigger stock_identity before insert or update on public.inventory_items
 for each row execute function public.shop_stock_identity();

create function public.shop_keep_stock_unit() returns trigger language plpgsql set search_path='' as $$
begin
 if old.unit<>new.unit and exists(select 1 from public.inventory_items where product_id=new.id) then
   raise sqlstate 'PT409' using message='This product has stock history. Review the unit before creating a new product.';
 end if;
 return new;
end $$;
create trigger keep_stock_unit before update of unit on public.products for each row execute function public.shop_keep_stock_unit();

create or replace function public.shop_add_stock(
  p_product_id uuid, p_count integer, p_quantity numeric, p_cost numeric,
  p_supplier_name text, p_supplier_bill_no text
)
returns table (id uuid, inventory_no text, product_id uuid, quantity numeric, status text)
language plpgsql security definer set search_path = ''
as $$
declare
  batch uuid := gen_random_uuid();
  stock_unit text;
  finish bigint;
  label_prefix text;
  label_digits integer;
begin
  if p_count is null or p_count not between 1 and 200 then
    raise exception 'Invalid inventory label count';
  end if;

  select unit into strict stock_unit from public.products p where p.id=p_product_id for share;
  if p_quantity is null or p_quantity<=0 or round(p_quantity,3)<>p_quantity or
    (stock_unit='NO' and p_quantity<>1) or (stock_unit='MT' and p_count<>1) then
    raise sqlstate 'PT409' using message='Receive one number per piece or one roll at a time.';
  end if;
  update public.inventory_number_counter as c set last_number = c.last_number + p_count
  where singleton returning c.last_number, c.prefix, c.digits
  into strict finish, label_prefix, label_digits;

  return query
    with inserted as (
      insert into public.inventory_items as i (
        inventory_no, product_id, quantity, received_quantity, status,
        cost, supplier_name, supplier_bill_no, receipt_batch
      )
      select label_prefix || lpad(n::text, greatest(label_digits, length(n::text)), '0'),
             p_product_id, p_quantity, p_quantity, 'available', p_cost, p_supplier_name, p_supplier_bill_no, batch
      from generate_series(finish - p_count + 1, finish) as n
      returning i.id, i.inventory_no, i.product_id, i.quantity, i.status
    )
    select i.id, i.inventory_no, i.product_id, i.quantity, i.status from inserted i
    order by length(i.inventory_no), i.inventory_no collate "C";
end;
$$;

revoke all on function public.shop_add_stock(uuid,integer,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function public.shop_add_stock(uuid,integer,numeric,numeric,text,text) to service_role;

-- Quarantine evidence is separate from on-hand quantities and historical receipts.
create table public.barcode_reviews (
 stock_id uuid primary key references public.inventory_items(id),
 reason text not null, reviewed_by uuid, evidence text, reviewed_at timestamptz
);
alter table public.barcode_reviews enable row level security;
revoke all on public.barcode_reviews from public,anon,authenticated,service_role;
grant select on public.barcode_reviews to service_role;

with claims as (
 select s.id,string_agg(r.legacy_id||' / '||r.product_code,', ' order by legacy_id) receipts
 from public.inventory_items s join public.legacy_purchase_receipts r
 on s.inventory_no between r.first_inventory_no and r.last_inventory_no
 and length(s.inventory_no)=length(r.first_inventory_no) and length(s.inventory_no)=length(r.last_inventory_no)
 and r.first_inventory_no ~ '^IN[0-9]+$' and r.first_inventory_no<>'IN0000000'
 and r.last_inventory_no ~ '^IN[0-9]+$' and r.last_inventory_no<>'IN0000000'
 group by s.id having count(distinct r.product_code)>1
), risks as (
 select s.id,concat_ws(' · ', 'Check receipts '||c.receipts,
   case when p.unit='NO' and s.quantity>1 then 'Count and split individual pieces'
        when p.unit='MT' and g.name<>'FABRICS' and s.quantity>1 and s.quantity=trunc(s.quantity)
        then 'Confirm metres or pieces before labelling' end) reason
 from public.inventory_items s join public.products p on p.id=s.product_id
 join public.product_groups g on g.id=p.group_id left join claims c on c.id=s.id
)
insert into public.barcode_reviews(stock_id,reason) select id,reason from risks where reason<>'';

-- These are possible old print runs, not evidence that a sticker was used.
create table public.barcode_exposure as
 select target.id, string_agg(src.inventory_no||' / '||p.code,', ' order by src.inventory_no) origins
 from public.inventory_items src join public.products p on p.id=src.product_id
 join public.product_groups g on g.id=p.group_id
 join public.inventory_items target on target.product_id<>src.product_id and
 target.inventory_no>src.inventory_no and target.inventory_no<=
 'IN'||lpad((substring(src.inventory_no from 3)::bigint+src.quantity::integer-1)::text,7,'0')
 where src.inventory_no ~ '^IN[0-9]{7}$' and g.name<>'FABRICS' and src.quantity between 2 and 200
 and src.quantity=trunc(src.quantity) group by target.id;
alter table public.barcode_exposure enable row level security;
revoke all on public.barcode_exposure from public,anon,authenticated,service_role;
grant select on public.barcode_exposure to service_role;

create view public.shop_stock_checks with (security_invoker=true) as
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
 coalesce(b.qty,0) billed,b.bills,r.reason review,
 concat_ws(' · ',r.reason,'Possible old sticker from '||e.origins,
 case when (s.quantity>0)<>(s.status='available') then 'Status and quantity disagree' end,
 case when b.wrong then 'Bill and stock identity differ' end,
 case when s.quantity+b.qty<>s.received_quantity or (b.qty is null and s.quantity<>s.received_quantity)
 then 'Received less billed differs from stock' end,
 case when p.unit='NO' and s.quantity>0 and b.qty>0 then 'Piece already billed' end
 ) issue
from public.inventory_items s join public.products p on p.id=s.product_id
left join billed b on b.stock_id=s.id
left join public.barcode_exposure e on e.id=s.id
left join public.barcode_reviews r on r.stock_id=s.id and r.reviewed_at is null;
revoke all on public.shop_stock_checks from public,anon,authenticated;
grant select on public.shop_stock_checks to service_role;

-- Called with the stock row locked. An old bill may have only a printed number.
create function public.shop_barcode_check(s public.inventory_items, remaining numeric)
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
 if s.received_quantity<=0 or mismatch or (u='NO' and (billed>0 or remaining<>1)) or
   (s.received_quantity>0 and billed+remaining>s.received_quantity) then
  raise sqlstate 'PT409' using message=s.inventory_no||' conflicts with stock or billing history. Check the original bill.';
 end if;
end $$;

-- Checkout, invoice additions and exchanges all debit the stock before inserting a line.
create function public.shop_check_new_line() returns trigger language plpgsql set search_path='' as $$
declare s public.inventory_items;
begin
 if new.inventory_item_id is not null and new.stitching_order_id is null then
   select * into strict s from public.inventory_items where id=new.inventory_item_id for update;
   if new.product_id<>s.product_id or new.inventory_no<>s.inventory_no then
      raise sqlstate 'PT409' using message='Stock identity changed. Scan again.';
   end if;
   perform public.shop_barcode_check(s,s.quantity+new.quantity);
 end if;
 return new;
end $$;
create trigger check_new_stock_line before insert on public.invoice_lines for each row execute function public.shop_check_new_line();

-- Preview and authorization use the same lookup. Lock in a consistent order for concurrent tills.
create function public.shop_labels(p_numbers text[],p_actor uuid,p_reason text,p_preview jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 s public.inventory_items;
 labels jsonb='[]'::jsonb;
 label jsonb;
 reprint boolean;
begin
 if coalesce(cardinality(p_numbers),0) not between 1 and 200 or
   (select count(distinct n) from unnest(p_numbers) n)<>cardinality(p_numbers) or p_actor is null then
   raise sqlstate 'PT409' using message='Choose 1–200 distinct inventory numbers.';
 end if;
 perform 1 from public.inventory_items where inventory_no=any(p_numbers) order by id for update;
 for s in select * from public.inventory_items where inventory_no=any(p_numbers) order by array_position(p_numbers,inventory_no) loop
   if s.status<>'available' or s.quantity<=0 or s.received_quantity<=0 or s.inventory_no !~ '^IN[0-9]+$' or s.inventory_no ~ '^IN0+$' then
     raise sqlstate 'PT409' using message=s.inventory_no||' is unavailable. Remove it from the selection.';
   end if;
   perform public.shop_barcode_check(s,s.quantity);
   reprint:=s.receipt_batch is null or exists(select 1 from public.shop_audit where record_id=s.id and action in ('label_print','label_reprint'));
   select jsonb_build_object('number',s.inventory_no,'price',price,'caption',code,'name',name,
     'unit',unit,'quantity',s.quantity,'reprint',reprint) into label from public.products where id=s.product_id for share;
   labels:=labels||jsonb_build_array(label);
   if p_preview is not null then
     if reprint and coalesce(length(btrim(p_reason)),0) not between 4 and 160 then
       raise sqlstate 'PT409' using message='Enter a reason for replacing an existing label.';
     end if;
     insert into public.shop_audit(actor_id,action,record_table,record_id,detail)
     values(p_actor,case when reprint then 'label_reprint' else 'label_print' end,'inventory_items',s.id,
       label||jsonb_build_object('reason',p_reason));
   end if;
 end loop;
 if jsonb_array_length(labels)<>cardinality(p_numbers) then
   raise sqlstate 'PT409' using message='Inventory number not found. Use exact saved numbers only.';
 end if;
 if p_preview is not null and labels<>p_preview then
   raise sqlstate 'PT409' using message='Stock, price or print history changed. Preview again.';
 end if;
 return labels;
end $$;
revoke all on function public.shop_labels(text[],uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.shop_labels(text[],uuid,text,jsonb) to service_role;

-- Only a confirmed count can split an untouched piece lot. Preserve the original
-- purchase, retire the old sticker and record the allocation without a second purchase.
create function public.shop_review_label(p_id uuid,p_actor uuid,p_evidence text,p_count numeric,p_split boolean)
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
 elsif u='NO' and s.quantity<>1 then
   raise sqlstate 'PT409' using message='Count and split this lot before printing.';
 end if;
 update public.barcode_reviews set reviewed_by=p_actor,evidence=p_evidence,reviewed_at=now() where stock_id=s.id;
 insert into public.shop_audit(actor_id,action,record_table,record_id,detail)
 values(p_actor,'label_review','inventory_items',s.id,jsonb_build_object('number',s.inventory_no,'evidence',p_evidence,
 'original_received',s.received_quantity,'quantity',s.quantity,'replacement_numbers',numbers));
 return numbers;
end $$;
revoke all on function public.shop_review_label(uuid,uuid,text,numeric,boolean) from public,anon,authenticated;
grant execute on function public.shop_review_label(uuid,uuid,text,numeric,boolean) to service_role;

create table public.stock_check_days (
 day date primary key default ((now() at time zone 'Asia/Kolkata')::date),
 checked_at timestamptz not null default now(), issues jsonb not null
);
alter table public.stock_check_days enable row level security;
revoke all on public.stock_check_days from public,anon,authenticated,service_role;
grant select on public.stock_check_days to service_role;
create function public.shop_daily_stock_check() returns void language sql security invoker set search_path='' as $$
 insert into public.stock_check_days(issues)
 select coalesce(jsonb_agg(to_jsonb(c) order by inventory_no),'[]'::jsonb)
 from public.shop_stock_checks c where issue<>''
 on conflict(day) do nothing;
$$;
revoke all on function public.shop_daily_stock_check() from public,anon,authenticated,service_role;
create function public.shop_stock_report(p_day date default null) returns jsonb
language sql security invoker set search_path='' as $$
 select jsonb_build_object('checked',coalesce(p_day::text,now()::text),
 'days',(select jsonb_agg(day order by day desc) from (select day from public.stock_check_days order by day desc limit 60) d),
 'issues',case when p_day is null then
 (select coalesce(jsonb_agg(to_jsonb(c) order by inventory_no),'[]'::jsonb)
 from public.shop_stock_checks c where issue<>'')
 else (select issues from public.stock_check_days where day=p_day) end,
 'history',(select jsonb_agg(a order by a.at desc) from
 (select at,actor_id,action,detail from public.shop_audit where action in ('label_print','label_reprint','label_review') order by at desc limit 200) a));
$$;
revoke all on function public.shop_stock_report(date) from public,anon,authenticated;
grant execute on function public.shop_stock_report(date) to service_role;
alter function public.shop_preview_inventory_item(text) rename to shop_stock_preview_raw;
create function public.shop_preview_inventory_item(p_inventory_no text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare s public.inventory_items;
begin
 select * into s from public.inventory_items where inventory_no=upper(btrim(p_inventory_no));
 if not found then return null; end if;
 if s.status<>'available' or s.quantity<=0 then
   raise sqlstate 'PT409' using message=s.inventory_no||' is sold or unavailable.';
 end if;
 perform public.shop_barcode_check(s,s.quantity);
 return public.shop_stock_preview_raw(s.inventory_no);
end $$;
revoke all on function public.shop_preview_inventory_item(text) from public,anon,authenticated;
grant execute on function public.shop_preview_inventory_item(text) to service_role;
notify pgrst,'reload schema';
commit;
