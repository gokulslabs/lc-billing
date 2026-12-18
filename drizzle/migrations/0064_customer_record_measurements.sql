begin;
create function public.shop_update_customer_record_measurements(p_id uuid, p_measurements jsonb)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  if jsonb_typeof(p_measurements) is distinct from 'array'
     or jsonb_array_length(p_measurements) > 40 then
    raise exception 'Invalid measurements';
  end if;
  perform 1 from public.stitching_orders where id=p_id and customer_record for update;
  if not found then return false; end if;
  delete from public.stitching_order_measurements where order_id=p_id;
  insert into public.stitching_order_measurements(order_id,label,value,sort_order)
  select p_id, m->>'label', m->>'value', n::integer
  from jsonb_array_elements(p_measurements) with ordinality as x(m,n);
  return true;
end;
$$;
revoke all on function public.shop_update_customer_record_measurements(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.shop_update_customer_record_measurements(uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
