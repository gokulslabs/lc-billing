-- Only invoked inside verify.sh's new cluster. Keep retail history present
-- while installing the pilot and when comparing the rollback checkpoint.
insert into public.product_groups(id,code,name)
values('60000000-1000-4000-8000-000000000001','TESTBEFORE','Pre-pilot fixtures');
insert into public.products(id,code,name,unit,price,group_id)
values('60000000-1000-4000-8000-000000000002','BEFORE-1','Synthetic kurta','NO',100,
  '60000000-1000-4000-8000-000000000001');
select id from public.shop_receive_stock_once('pre-pilot-receipt',null,
  '60000000-1000-4000-8000-000000000002','IN7012345',1,1,45.50,'Sample supplier','QA-1');
select id from public.shop_receive_stock_once('pre-pilot-receipt-2',null,
  '60000000-1000-4000-8000-000000000002','IN7012346',1,1,46.50,'Sample supplier','QA-2');
set role service_role;
select public.shop_checkout_invoice('pre-pilot-sale','synthetic',null,current_date,
  '{"customer":{"kind":"walk-in"},"lines":[{"inventoryNo":"IN7012345","productId":"60000000-1000-4000-8000-000000000002","quantity":1,"rate":100}],"discount":0,"total":100,"paymentMode":"UPI","received":100}');
