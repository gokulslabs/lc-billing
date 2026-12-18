-- Keep only the preview digest, not another copy of the workbook.
create table reviewed_batches(
  actor_id uuid not null references staff_users,
  operation_id uuid not null,
  digest text not null,
  expires_at timestamptz not null,
  primary key(actor_id,operation_id)
);
grant select,insert,update,delete on reviewed_batches to lc_pilot_api;
