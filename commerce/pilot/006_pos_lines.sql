-- Cover direct line writers too. A mapped line must refer to the actual
-- piece already deducted by Billing in this sale, never just a matching SKU.
create function guard_invoice_piece() returns trigger language plpgsql security definer
set search_path=pg_catalog,commerce,pg_temp as $$
declare piece public.inventory_items;
begin
  select i.* into piece from shelf s join public.inventory_items i on i.id=s.item_id
    where s.item_id=new.inventory_item_id or s.barcode=upper(btrim(new.inventory_no))
    order by i.id limit 1 for update of i;
  if not found then return new; end if;
  if (new.inventory_item_id,new.inventory_no,new.product_id,new.quantity)
       is distinct from (piece.id,piece.inventory_no,piece.product_id,1::numeric)
      or piece.status<>'sold' or piece.quantity<>0
      or exists(select 1 from claims where item_id=piece.id and state not in ('released','returned')) then
    raise sqlstate 'PT409' using message='This barcode cannot be added to a retail invoice.';
  end if;
  return new;
end $$;
revoke all on function guard_invoice_piece() from public;
create trigger check_web_commitment before insert or update of inventory_item_id,inventory_no,product_id,quantity
  on public.invoice_lines for each row execute function guard_invoice_piece();
