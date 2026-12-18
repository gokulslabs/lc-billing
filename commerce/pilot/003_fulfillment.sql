create function parcel_pick() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare parcel order_shipments; assigned int;
begin
  select * into strict parcel from order_shipments where id=new.shipment_id;
  if parcel.exchange_id is not null then
    perform take_pieces(parcel.order_id,new.sku_id,new.location_id,new.quantity,parcel.id);
  else
    update claims set shipment_id=parcel.id where id in (
      select c.id from claims c join shelf s on s.item_id=c.item_id
      where c.order_id=parcel.order_id and s.sku_id=new.sku_id
        and c.state='allocated' and c.shipment_id is null order by c.id limit new.quantity);
    get diagnostics assigned = row_count;
    if assigned<>new.quantity then raise sqlstate 'PT409' using message='No matching pieces to pack.'; end if;
  end if;
  return null;
end $$;
create trigger parcel_picks after insert on shipment_stock for each row execute function parcel_pick();

create function move_piece(piece uuid,target_quantity int) returns void language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
begin
  insert into physical_writes values(piece,target_quantity);
  update public.inventory_items set quantity=target_quantity,
    status=case when target_quantity=0 then 'sold' else 'available' end
  where id=piece and quantity=1-target_quantity
    and status=case when target_quantity=0 then 'available' else 'sold' end;
  if not found or exists(select 1 from physical_writes where item_id=piece) then
    raise sqlstate 'PT409' using message='Barcode state changed. Recheck the parcel.';
  end if;
end $$;
create function update_parcel() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare piece uuid;
begin
  if new.status='cancelled' then
    update claims set shipment_id=null,scanned_by=null,scanned_at=null,
      state=case when new.exchange_id is null then state else 'released' end
      where shipment_id=new.id and state='allocated';
  elsif new.status='dispatched' and old.status='draft' then
    if (select count(*) from claims where shipment_id=new.id and state='allocated' and scanned_at is not null)
       <> (select coalesce(sum(quantity),0) from shipment_stock where shipment_id=new.id) then
      raise sqlstate 'PT409' using message='Scan every reserved barcode before dispatch.';
    end if;
    for piece in update claims set state='dispatched', dispatched_at=new.dispatched_at
      where shipment_id=new.id and state='allocated' returning item_id
    loop perform move_piece(piece,0); end loop;
  end if;
  return null;
end $$;
create trigger parcel_update after update of status on order_shipments
  for each row when (old.status is distinct from new.status) execute function update_parcel();

-- Record the actual returned barcodes. A partial or mixed-condition return
-- must never restore a different unit of the same size/colour.
create function inspect_return() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare item aftercare_stock; rec record; results record;
begin
  if old.status<>'received' then raise sqlstate 'PT409' using message='Receive this return before inspection.'; end if;
  for item in select * from aftercare_stock where case_id=new.id loop
    select count(*) filter(where c.disposition='sellable') as good,
      count(*) filter(where c.disposition='damaged') as damaged,
      count(*) filter(where c.disposition='non_sellable') as other
    into results from claims c join shelf s on c.item_id=s.item_id
    where c.case_id=new.id and c.shipment_id=new.shipment_id and c.state='dispatched' and s.sku_id=item.sku_id;
    if (results.good,results.damaged,results.other)<>(item.sellable,item.damaged,item.non_sellable)
      or results.good+results.damaged+results.other<>item.quantity then
      raise sqlstate 'PT409' using message='Scan the returned pieces and verify their inspection results.';
    end if;
  end loop;
  for rec in update claims set state=case when disposition='sellable' then 'returned' else disposition end
    where case_id=new.id and state='dispatched' returning item_id,state
  loop
    if rec.state='returned' then perform move_piece(rec.item_id,1); end if;
  end loop;
  return null;
end $$;
create trigger inspect after update of status on aftercare_cases
  for each row when (new.status='inspected' and old.status<>'inspected') execute function inspect_return();
