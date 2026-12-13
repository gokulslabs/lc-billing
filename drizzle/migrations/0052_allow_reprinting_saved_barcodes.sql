begin;

-- Printing a saved label does not authorize a sale or change the stock record.
create or replace function public.shop_labels(p_numbers text[],p_actor uuid,p_reason text,p_preview jsonb)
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
   if s.status='retired' or s.inventory_no !~ '^IN[0-9]+$' or s.inventory_no ~ '^IN0+$' then
     raise sqlstate 'PT409' using message=s.inventory_no||' is retired or invalid. Remove it from the selection.';
   end if;
   reprint:=s.receipt_batch is null or s.status='sold' or exists(select 1 from public.shop_audit where record_id=s.id and action in ('label_print','label_reprint'));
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

notify pgrst, 'reload schema';
commit;
