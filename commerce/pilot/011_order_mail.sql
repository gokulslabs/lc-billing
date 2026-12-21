-- The event and its delivery work commit together. Never backfill historical orders.
create table commerce.order_mail (
  id bigint generated always as identity primary key,
  order_id uuid not null references commerce.customer_orders(id),
  event text not null,
  shipment_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  due_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0,
  sent_at timestamptz
);
create index order_mail_pending on commerce.order_mail(due_at,id) where sent_at is null;
create index order_mail_sequence on commerce.order_mail(order_id,id) where sent_at is null;
revoke all on commerce.order_mail from public, anon, authenticated, service_role;
grant select, update (due_at, attempts, sent_at) on commerce.order_mail to lc_pilot_api;

create function commerce.queue_order_mail() returns trigger
language plpgsql security definer set search_path = pg_catalog, commerce, pg_temp as $$
begin
  if tg_table_name = 'order_events' then
    insert into commerce.order_mail(order_id,event) values(new.order_id,new.status);
  else
    insert into commerce.order_mail(order_id,event,shipment_id) values(new.order_id,new.action,new.shipment_id);
  end if;
  return new;
end $$;
revoke all on function commerce.queue_order_mail() from public,anon,authenticated,service_role;
create trigger mail_order after insert on commerce.order_events
for each row execute function commerce.queue_order_mail();
create trigger mail_fulfillment after insert on commerce.fulfillment_events
for each row when (new.action in ('dispatch','deliver','fail','retry_delivery','start_rto','receive_rto',
  'request_case','approve_case','reject_case','receive_case','inspect_case','resolve_exchange_credit'))
execute function commerce.queue_order_mail();
