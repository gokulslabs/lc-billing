begin;

alter table public.user_roles add column login_enabled boolean not null default true;
alter table public.employees add column archived_at timestamptz;

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles where user_id = _user_id and role = _role and login_enabled
  );
$$;

alter policy "Users read own roles" on public.user_roles
  using (auth.uid() = user_id and login_enabled);

create function public.shop_update_team_access(
  actor uuid, member uuid, next_role public.app_role, access_action text
)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  currently_enabled boolean;
  was_admin boolean;
  archived timestamptz;
begin
  -- Every role or access change must check the administrator count against the same state.
  lock table public.user_roles in share row exclusive mode;
  if not public.has_role(actor, 'admin') then
    raise sqlstate 'PT409' using message = 'Only an active administrator can change team access.';
  end if;

  select archived_at into archived from public.employees where id = member for update;
  if not found then
    raise sqlstate 'PT409' using message = 'Team member not found.';
  end if;

  select coalesce(bool_or(login_enabled), true), coalesce(bool_or(login_enabled and role = 'admin'), false)
  into currently_enabled, was_admin from public.user_roles where user_id = member;
  if access_action is not null and access_action not in ('allow', 'block', 'archive') then
    raise sqlstate 'PT409' using message = 'Choose a valid access action.';
  end if;
  if member = actor and (access_action is not null or next_role is distinct from 'admin') then
    raise sqlstate 'PT409' using message = 'You cannot disable, archive, or demote your own account.';
  end if;
  if was_admin and (access_action in ('block', 'archive') or (next_role is not null and next_role <> 'admin'))
    and not exists (select 1 from public.user_roles where user_id <> member and role = 'admin' and login_enabled) then
    raise sqlstate 'PT409' using message = 'Keep at least one administrator with login access.';
  end if;
  if archived is not null then
    raise sqlstate 'PT409' using message = 'This team member has been archived.';
  end if;

  if next_role is not null then
    delete from public.user_roles where user_id = member and role <> next_role;
    insert into public.user_roles (user_id, role, login_enabled)
    values (member, next_role, currently_enabled)
    on conflict (user_id, role) do update set login_enabled = excluded.login_enabled;
  end if;
  if access_action is not null then
    if access_action = 'allow' and not exists (select 1 from public.user_roles where user_id = member) then
      raise sqlstate 'PT409' using message = 'Assign a role before allowing login.';
    end if;
    update public.user_roles set login_enabled = (access_action = 'allow') where user_id = member;
    if access_action = 'archive' then
      update public.employees set archived_at = now() where id = member;
    end if;
  end if;
end;
$$;

revoke all on function public.shop_update_team_access(uuid, uuid, public.app_role, text)
from public, anon, authenticated;
grant execute on function public.shop_update_team_access(uuid, uuid, public.app_role, text) to service_role;
create function public.shop_validate_active_tailor()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if new.tailor_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.tailor_id is not distinct from old.tailor_id then
    return new;
  end if;
  perform 1 from public.employees where id = new.tailor_id and archived_at is null for share;
  if not found then
    raise sqlstate 'PT409' using message = 'Choose an active tailor.';
  end if;
  return new;
end;
$$;

create trigger validate_active_tailor
  before insert or update of tailor_id on public.stitching_orders
  for each row execute function public.shop_validate_active_tailor();

notify pgrst, 'reload schema';

commit;
