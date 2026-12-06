begin;

create table public.staff_attendance (
  employee_id uuid not null references public.employees(id) on delete restrict,
  work_date date not null,
  status text not null check (status in ('present', 'half_day', 'absent', 'leave')),
  check_in time,
  check_out time,
  note text not null default '' check (char_length(note) <= 500),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (employee_id, work_date)
);

create index staff_attendance_work_date_idx on public.staff_attendance (work_date);
alter table public.staff_attendance enable row level security;

create table public.whatsapp_campaigns (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 120),
  message text not null check (char_length(trim(message)) between 1 and 2000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.whatsapp_campaigns enable row level security;
revoke all on public.staff_attendance, public.whatsapp_campaigns from public, anon, authenticated;
grant select, insert, update on public.staff_attendance to service_role;
grant select, insert, update, delete on public.whatsapp_campaigns to service_role;

notify pgrst, 'reload schema';
commit;
