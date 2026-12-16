-- Imported duplicates keep their IDs and codes. Only a new or changed code
-- takes a lock. Serialize across groups because manual codes can use any prefix.
create index if not exists products_normalized_code on public.products (upper(btrim(code)));

create or replace function public.shop_assign_product_code()
returns trigger language plpgsql set search_path = '' as $$
declare
  prefix text;
  serial text;
begin
  if tg_op = 'UPDATE' and upper(btrim(old.code)) = upper(btrim(new.code)) then
    new.code := old.code;
    return new;
  end if;
  perform pg_advisory_xact_lock(524103, 1);
  new.code := upper(btrim(new.code));
  if tg_op = 'INSERT' and coalesce(new.code, '') = '' then
    select upper(btrim(code)) into strict prefix from public.product_groups where id = new.group_id;
    -- Include both JW0012 and JW-0012. Treat the group prefix as literal text.
    select (coalesce(max(ltrim(suffix, '-')::numeric), 0) + 1)::text into serial
    from (
      select substr(upper(btrim(code)), length(prefix) + 1) as suffix
      from public.products where starts_with(upper(btrim(code)), prefix)
    ) codes
    where suffix ~ '^-?[0-9]+$';
    new.code := prefix || '-' || lpad(serial, greatest(4, length(serial)), '0');
  end if;
  if coalesce(new.code, '') = '' or length(new.code) > 40 then
    raise sqlstate 'PT409' using message = 'Enter a product code of 1 to 40 characters.';
  end if;
  if exists (select 1 from public.products where upper(btrim(code)) = new.code) then
    raise unique_violation using message = 'That product code is already used.';
  end if;
  return new;
end;
$$;

drop trigger if exists assign_product_code on public.products;
create trigger assign_product_code before insert or update of code on public.products
for each row execute function public.shop_assign_product_code();

-- A shared name and book number is a warning, never grounds to merge cards.
create or replace function public.shop_customer_duplicate(
  p_name text, p_book text, p_phone text, p_except uuid
) returns text language sql stable set search_path = '' as $$
  select case
    when nullif(btrim(p_phone), '') is not null and exists (
      select 1 from public.customers where id is distinct from p_except and phone = btrim(p_phone)
    ) then 'phone'
    when nullif(btrim(p_book), '') is not null and exists (
      select 1 from public.customers where id is distinct from p_except
        and lower(btrim(book_no)) = lower(btrim(p_book))
        and lower(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g'))
          = lower(regexp_replace(btrim(p_name), '[[:space:]]+', ' ', 'g'))
    ) then 'card'
  end;
$$;
revoke all on function public.shop_customer_duplicate(text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.shop_customer_duplicate(text,text,text,uuid) to service_role;
