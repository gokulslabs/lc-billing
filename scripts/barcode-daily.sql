-- Production Supabase uses UTC. 18:35 UTC is 00:05 the next day in India.
begin;
create extension if not exists pg_cron;
select cron.schedule('lc-daily-stock-review','35 18 * * *','select public.shop_daily_stock_check()');
select public.shop_daily_stock_check();
commit;
