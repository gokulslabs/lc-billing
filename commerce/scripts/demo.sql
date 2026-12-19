-- Disposable sandbox only. Emulate Supabase role grants for local PostgREST.
create or replace function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims',true),'')::json->>'sub')::uuid
$$;
grant usage on schema auth to anon,authenticated,service_role;
grant all on all tables in schema public to service_role;
grant usage,select on all sequences in schema public to service_role;
grant select on public.profiles,public.user_roles to authenticated;
do $$
declare
  who text; person uuid;
begin
  foreach who in array array['admin','staff','master'] loop
    person := gen_random_uuid();
    insert into auth.users(id,email,raw_user_meta_data) values(person,who||'@example.test','{"account_type":"customer"}');
    insert into public.employees(id,full_name,email,department) values(person,'Demo '||who,who||'@example.test','ADMIN');
    insert into public.user_roles(user_id,role) values(person,who::public.app_role);
  end loop;
end $$;
-- Exercise the restricted tailoring login against both assigned and unrelated work.
insert into public.staff_module_access(user_id,module_keys,master_id)
select id,array['stitching'],(select id from public.tailoring_masters where name='Imran')
from public.employees where email='master@example.test';
with customer as (
  insert into public.customers(name,phone) values('Demo tailoring customer','9999991234') returning id
)
insert into public.stitching_orders(order_no,customer_id,ordered_on,status,customer_record,master_id,amount)
select 'DEMO-' || m.name,c.id,current_date,'PENDING',false,m.id,415
from customer c cross join public.tailoring_masters m where m.name in ('Imran','Adil');
insert into commerce.categories(slug,name,description,published) values('kurtas','Kurtas','Handcrafted kurtas',true);
insert into commerce.collections(slug,name,description,published) values('spring','Spring','The spring collection',true);
insert into public.products(id,code,name,unit,price,group_id) values
  ('60000000-1000-4000-8000-000000000003','SPR-002','Rose cotton kurta','NO',1250,'60000000-1000-4000-8000-000000000001'),
  ('60000000-1000-4000-8000-000000000004','SPR-003','Indigo tunic','NO',850,'60000000-1000-4000-8000-000000000001'),
  ('60000000-1000-4000-8000-000000000005','SPR-004','Cotton fabric','MT',50,'60000000-1000-4000-8000-000000000001');
select id from public.shop_receive_stock_once('demo-rose7',null,'60000000-1000-4000-8000-000000000003','IN7012347',1,1,390,'Sample supplier','QA-3');
select id from public.shop_receive_stock_once('demo-rose8',null,'60000000-1000-4000-8000-000000000003','IN7012348',1,1,390,'Sample supplier','QA-3');
select id from public.shop_receive_stock_once('demo-rose9',null,'60000000-1000-4000-8000-000000000003','IN7012349',1,1,390,'Sample supplier','QA-3');
select id from public.shop_receive_stock_once('demo-blue',null,'60000000-1000-4000-8000-000000000004','IN7012350',1,1,210,'Sample supplier','QA-4');
select id from public.shop_receive_stock_once('demo-cloth',null,'60000000-1000-4000-8000-000000000005','IN7012351',1,8,20,'Sample supplier','QA-5');

-- A photo-only draft fixture with a legacy piece awaiting cost verification.
insert into public.products(id,code,name,unit,price,group_id) values
 ('60000000-1000-4000-8000-000000000006','TST - 006','Teal test saree','NO',50000,'60000000-1000-4000-8000-000000000001');
insert into public.inventory_items(product_id,inventory_no,quantity,received_quantity)
 values('60000000-1000-4000-8000-000000000006','IN7012352',1,1);

-- A counted test piece for storefront publishing. The real photo stays outside Git.
insert into public.product_groups(id,code,name)
values('60000000-1000-4000-8000-000000000007','TSTSAREE','Sarees');
insert into public.products(id,code,name,unit,price,group_id) values
 ('60000000-1000-4000-8000-000000000008','TST-008','Teal Stripe Saree','NO',50000,'60000000-1000-4000-8000-000000000007');
select id from public.shop_receive_stock_once('demo-teal',null,'60000000-1000-4000-8000-000000000008','IN7012353',1,1,500,'Sample supplier','QA-8');
