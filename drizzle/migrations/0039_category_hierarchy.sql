begin;

alter table public.product_groups
  add column parent_id uuid,
  add column is_main_category boolean generated always as (parent_id is null) stored,
  add column parent_must_be_main boolean generated always as (true) stored,
  add constraint product_groups_root_identity unique (id, is_main_category),
  add constraint product_groups_category_parent_fk
    foreign key (parent_id, parent_must_be_main)
    references public.product_groups (id, is_main_category) on delete restrict,
  add constraint product_groups_no_service_children
    check (parent_id is distinct from 'c6ee1e16-90bb-4f6a-a2f5-b854e9193676'::uuid);

create index product_groups_parent_idx on public.product_groups (parent_id)
  where parent_id is not null;

notify pgrst, 'reload schema';

commit;
