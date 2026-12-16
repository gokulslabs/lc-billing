begin;

alter table public.stitching_orders add column manual_bill_no text
  check (manual_bill_no is null or length(btrim(manual_bill_no)) between 1 and 40);

-- Populate only orders with one identifiable, active invoice.
update public.stitching_orders s set manual_bill_no = linked.bill_no
from (
  select l.stitching_order_id, min(b.bill_no) as bill_no
  from public.invoice_lines l join public.invoices b on b.id = l.invoice_id
  where l.stitching_order_id is not null and b.status <> 'cancelled'
  group by l.stitching_order_id having count(distinct b.id) = 1
) linked
where s.id = linked.stitching_order_id and not s.customer_record;

create or replace function public.shop_save_tailoring_order(p_id uuid, p_order jsonb, p_measurements jsonb)
returns uuid language plpgsql security invoker set search_path = ''
as $$
declare
  saved_id uuid;
begin
  if p_order ? 'manual_bill_no' and
     coalesce(length(btrim(p_order ->> 'manual_bill_no')), 0) not between 1 and 40 then
    raise sqlstate 'PT409' using message = 'Enter a bill number of up to 40 characters.';
  end if;
  if p_order ? 'tailor_id' then
    saved_id := public.shop_save_stitching_assignment(p_id, p_order, p_measurements);
  else
    saved_id := public.shop_save_stitching_order(p_id, p_order, p_measurements);
  end if;
  update public.stitching_orders set
    wearer = case when p_order ? 'wearer' then p_order ->> 'wearer' else wearer end,
    garment_category = case when p_order ? 'garment_category' then p_order ->> 'garment_category' else garment_category end,
    design_details = case when p_order ? 'design_details' then p_order ->> 'design_details' else design_details end,
    garment_size = case when p_order ? 'garment_size' then p_order ->> 'garment_size' else garment_size end,
    tailoring_notes = case when p_order ? 'tailoring_notes' then p_order ->> 'tailoring_notes' else tailoring_notes end,
    other_measurements = case when p_order ? 'other_measurements' then p_order ->> 'other_measurements' else other_measurements end,
    manual_bill_no = case when p_order ? 'manual_bill_no' then btrim(p_order ->> 'manual_bill_no') else manual_bill_no end
  where id = saved_id;
  return saved_id;
end;
$$;

-- Orders created directly from an invoice already have a bill number.
create function public.shop_fill_tailoring_bill_number()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.stitching_order_id is not null then
    update public.stitching_orders s set manual_bill_no = b.bill_no
    from public.invoices b
    where s.id = new.stitching_order_id and b.id = new.invoice_id
      and b.status <> 'cancelled' and not s.customer_record and s.manual_bill_no is null;
  end if;
  return new;
end;
$$;

create trigger fill_tailoring_bill_number after insert or update of stitching_order_id, invoice_id
on public.invoice_lines for each row execute function public.shop_fill_tailoring_bill_number();

revoke all on function public.shop_fill_tailoring_bill_number() from public, anon, authenticated;
grant execute on function public.shop_fill_tailoring_bill_number() to service_role;
notify pgrst, 'reload schema';
commit;
