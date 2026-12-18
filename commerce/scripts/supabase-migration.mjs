// Generate SQL only. Apply as one transaction on an existing Billing database.
// No connection, credentials, demo bootstrap, sample stock or customer accounts.
import { migrationFiles } from '../dist-api/billing/database.js'

const bundle = [`
set local lock_timeout='2s';
set local statement_timeout='60s';
do $check$
begin
  if not pg_try_advisory_xact_lock(727230031)
     or to_regnamespace('commerce') is not null or to_regrole('lc_pilot_api') is not null
     or to_regprocedure('public.shop_preview_counted_piece(text)') is not null then
    raise exception 'Commerce already present or installation in progress';
  end if;
  if to_regprocedure('public.shop_checkout_invoice(text,text,uuid,date,jsonb)') is null
     or to_regprocedure('public.shop_is_shared_lot(text)') is null
     or to_regprocedure('public.shop_preview_inventory_item(text)') is null
     or to_regprocedure('public.has_role(uuid,public.app_role)') is null then
    raise exception 'Billing prerequisites missing';
  end if;
end $check$;
create role lc_pilot_api nologin noinherit;
create schema commerce;
revoke all on schema commerce from public, anon, authenticated, service_role;
set local search_path = commerce;
create table commerce.migrations (file text primary key, sha256 text not null);
`]
let expected = 0
for await (const { key, sha, sql } of migrationFiles()) {
  if (!/^[a-z0-9_/]+\.sql$/.test(key)) throw Error('Unexpected migration name')
  bundle.push(`-- ${key}\n${sql}\ninsert into commerce.migrations values ('${key}','${sha}');`)
  expected++
}
bundle.push(`
revoke all on all functions in schema commerce from public, anon, authenticated, service_role;
revoke all on all tables in schema commerce from public, anon, authenticated, service_role;
revoke all on all sequences in schema commerce from public, anon, authenticated, service_role;
do $check$
begin
  if (select count(*) from commerce.migrations) <> ${expected}
     or exists (select 1 from commerce.shelf)
     or exists (select 1 from commerce.customer_orders)
     or exists (select 1 from commerce.listings)
     or exists (select 1 from pg_roles where rolname in ('anon','authenticated','service_role')
                and has_schema_privilege(rolname,'commerce','USAGE'))
     or has_function_privilege('authenticated','public.shop_preview_counted_piece(text)','EXECUTE')
     or not has_function_privilege('service_role','public.shop_preview_counted_piece(text)','EXECUTE')
     or not has_table_privilege('lc_pilot_api','commerce.billing_catalog','SELECT')
     or has_table_privilege('lc_pilot_api','public.inventory_items','UPDATE') then
    raise exception 'Commerce installation did not pass data and access checks';
  end if;
end $check$;
set local search_path to default;
`)
process.stdout.write(bundle.join('\n'))
