begin;

create function public.shop_add_invoice_tailoring_job(
  p_key text, p_hash text, p_actor uuid, p_invoice_id uuid, p_customer_id uuid,
  p_day date, p_order jsonb, p_measurements jsonb
)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  job_id uuid;
  job record;
begin
  if public.shop_operation_state(p_key, p_hash) = 'replay' then
    select result_id into job_id from public.shop_operations
    where idempotency_key = p_key and operation = 'add_invoice_tailoring_job';
    if job_id is null then
      raise sqlstate 'PT409' using message = 'This operation reference is already in use.';
    end if;
    return job_id;
  end if;

  perform 1
  from public.invoices i join public.customers c on c.id = i.customer_id
  where i.id = p_invoice_id and i.customer_id = p_customer_id
    and i.status in ('open', 'partial', 'paid') and upper(btrim(c.name)) <> 'NOT RECORDED'
  for update of i;
  if not found then
    raise sqlstate 'PT409' using message = 'This invoice or its customer changed. Reload the invoice before adding tailoring.';
  end if;

  if not exists (
    select 1 from public.stitching_products where id = (p_order ->> 'stitching_product_id')::uuid
  ) then
    raise sqlstate 'PT409' using message = 'This stitching type is no longer available.';
  end if;

  job_id := public.shop_save_tailoring_order(
    null,
    p_order || jsonb_build_object('customer_id', p_customer_id, 'ordered_on', p_day, 'status', 'PENDING'),
    p_measurements
  );
  select s.order_no, s.amount, p.name as garment into strict job
  from public.stitching_orders s join public.stitching_products p on p.id = s.stitching_product_id
  where s.id = job_id;

  insert into public.invoice_lines (
    invoice_id, product_id, inventory_no, quantity, rate, amount,
    product_code, product_name, group_name, stitching_order_id
  ) values (
    p_invoice_id, '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1', job.order_no, 1, job.amount, job.amount,
    'TAILOR-SVC', 'Stitching · ' || job.garment, 'Tailoring services', job_id
  );
  perform public.shop_refresh_invoice_status(p_invoice_id);

  insert into public.shop_operations
    (idempotency_key, request_hash, invoice_id, operation, result_id, result_status)
  values (p_key, p_hash, p_invoice_id, 'add_invoice_tailoring_job', job_id, 'ok');
  insert into public.shop_audit (actor_id, action, record_table, record_id, detail)
  values (p_actor, 'add_invoice_tailoring_job', 'invoices', p_invoice_id,
    jsonb_build_object('stitching_order_id', job_id, 'charge', job.amount));

  return job_id;
end;
$$;

revoke all on function public.shop_add_invoice_tailoring_job(text,text,uuid,uuid,uuid,date,jsonb,jsonb)
from public, anon, authenticated;
grant execute on function public.shop_add_invoice_tailoring_job(text,text,uuid,uuid,uuid,date,jsonb,jsonb)
to service_role;

notify pgrst, 'reload schema';

commit;
