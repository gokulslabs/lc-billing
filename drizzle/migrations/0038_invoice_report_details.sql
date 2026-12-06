begin;

create function public.shop_invoice_report_details(p_from date, p_to date)
returns table (
  "billNo" text, "billedOn" date, "customerName" text, "customerPhone" text,
  "lineCount" integer, gross numeric, discount numeric, net numeric,
  "paymentModes" text[], "recordedReturns" numeric
)
language sql stable security invoker set search_path = ''
as $$
  select b.bill_no, b.billed_on, coalesce(c.name, ''), c.phone,
    lines.line_count, lines.gross, lines.gross - lines.net, lines.net,
    payments.modes, payments.recorded_returns
  from public.invoices b
  left join public.customers c on c.id = b.customer_id
  cross join lateral (
    select count(*)::integer as line_count,
      coalesce(sum(round(quantity * rate, 2)), 0) as gross,
      coalesce(sum(amount), 0) as net
    from public.invoice_lines where invoice_id = b.id
  ) lines
  cross join lateral (
    select coalesce(
      array_agg(distinct mode order by mode) filter (where mode not in ('PENDING', 'SALES RETURN')),
      '{}'::text[]
    ) as modes,
    coalesce(sum(amount) filter (where mode = 'SALES RETURN'), 0) as recorded_returns
    from public.payments where invoice_id = b.id
  ) payments
  where b.billed_on between p_from and p_to and b.status not in ('draft', 'cancelled')
  order by b.billed_on, b.id;
$$;

revoke all on function public.shop_invoice_report_details(date, date) from public, anon, authenticated;
grant execute on function public.shop_invoice_report_details(date, date) to service_role;
notify pgrst, 'reload schema';

commit;
