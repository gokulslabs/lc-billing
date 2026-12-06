begin;

alter table public.expense_records
  add column noncash_method text,
  add constraint expense_records_noncash_method_check
    check (noncash_method is null or
      (sheet = 'ledger' and noncash_method in ('upi', 'bank-transfer', 'cheque', 'card')));

-- Editing the legacy ledger can remove the amount without going through the expense editor.
create function public.clear_missing_expense_payment_method()
returns trigger language plpgsql set search_path = ''
as $$
declare
  entered text;
begin
  if new.noncash_method is null then return new; end if;

  entered := substring(
    regexp_replace(btrim(coalesce(new.details -> 'cells' ->> 1, '')), '^₹[[:space:]]*', '')
    from '^(-?[0-9][0-9,]*(?:\.[0-9]+)?)'
  );
  if new.sheet <> 'ledger' or coalesce(replace(entered, ',', '')::numeric, 0) = 0 then
    new.noncash_method := null;
  end if;
  return new;
end;
$$;

create trigger expense_records_clear_missing_noncash
before insert or update of sheet, details, noncash_method on public.expense_records
for each row execute function public.clear_missing_expense_payment_method();

notify pgrst, 'reload schema';

commit;
