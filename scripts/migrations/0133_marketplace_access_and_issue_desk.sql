-- 0133: marketplace access gate and admin issue desk (2027-01-01).
-- Browsing remains public. Buying, offers, and new selling are approved-member
-- actions while the founder grows the marketplace.

begin;

create table if not exists public.marketplace_settings (
  id boolean primary key default true check (id),
  mode text not null default 'approved' check (mode in ('approved', 'open')),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

insert into public.marketplace_settings (id, mode)
values (true, 'approved')
on conflict (id) do nothing;

alter table public.marketplace_settings enable row level security;
drop policy if exists marketplace_settings_public_read on public.marketplace_settings;
create policy marketplace_settings_public_read
  on public.marketplace_settings for select to anon, authenticated using (true);
grant select on public.marketplace_settings to anon, authenticated;
revoke insert, update, delete on public.marketplace_settings from anon, authenticated;

create table if not exists public.marketplace_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now(),
  granted_by uuid,
  note text
);

alter table public.marketplace_access enable row level security;
drop policy if exists marketplace_access_self_read on public.marketplace_access;
create policy marketplace_access_self_read
  on public.marketplace_access for select to authenticated
  using (user_id = auth.uid());
grant select on public.marketplace_access to authenticated;
revoke insert, update, delete on public.marketplace_access from anon, authenticated;

insert into public.marketplace_access (user_id, note)
select distinct seller_id, 'had listings when the marketplace was gated'
from public.listings
where status in ('active', 'draft', 'reserved')
on conflict do nothing;

create or replace function public.mkt_user_allowed(p_user uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((select mode = 'open' from public.marketplace_settings where id), false)
    or exists (select 1 from public.marketplace_access where user_id = p_user);
$$;
grant execute on function public.mkt_user_allowed(uuid) to authenticated, service_role;
revoke execute on function public.mkt_user_allowed(uuid) from public, anon;

create or replace function public.user_collections_marketplace_gate()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.status = 'for_sale'
     and (tg_op = 'INSERT' or old.status is distinct from 'for_sale')
     and not public.mkt_user_allowed(new.user_id) then
    new.status := 'owned';
  end if;
  return new;
end;
$$;

-- The sync trigger is AFTER, so same-timing alphabetical ordering is moot.
-- Keep the gate name early anyway, in case the sync trigger changes later.
drop trigger if exists user_collections_aaa_marketplace_gate on public.user_collections;
create trigger user_collections_aaa_marketplace_gate
  before insert or update of status on public.user_collections
  for each row execute function public.user_collections_marketplace_gate();

create table if not exists public.admin_issue_state (
  kind text not null check (kind in ('message', 'catalog_request', 'import_misses', 'cover_scan')),
  ref text not null,
  status text not null check (status in ('open', 'fixed', 'no_action')),
  note text,
  updated_at timestamptz not null default now(),
  primary key (kind, ref)
);

alter table public.admin_issue_state enable row level security;
grant all on public.admin_issue_state to service_role;
revoke all on public.admin_issue_state from anon, authenticated;

commit;

-- Rollback:
-- begin;
-- drop trigger if exists user_collections_aaa_marketplace_gate on public.user_collections;
-- drop function if exists public.user_collections_marketplace_gate();
-- revoke execute on function public.mkt_user_allowed(uuid) from authenticated, service_role;
-- drop function if exists public.mkt_user_allowed(uuid);
-- drop table if exists public.admin_issue_state;
-- drop table if exists public.marketplace_access;
-- drop table if exists public.marketplace_settings;
-- commit;
