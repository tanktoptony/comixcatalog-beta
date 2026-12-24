begin;

create table public.seller_promises (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  version text not null,
  text_sha256 text not null check (text_sha256 ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz not null default now(),
  unique (user_id, version)
);
alter table public.seller_promises enable row level security;
create policy seller_promises_select_own on public.seller_promises for select to authenticated using (user_id = auth.uid());

create or replace function public.mkt_seller_promise_version() returns text language sql immutable security definer set search_path = public as $$ select '1' $$;
create or replace function public.mkt_photo_rule() returns jsonb language sql immutable security definer set search_path = public as $$
  select '{"listed_before":"2026-12-24T06:00:00Z","grace_until":"2027-01-07T06:00:00Z","closeups_from_cents":10000,"closeups_needed":2}'::jsonb
$$;

alter table public.listings add column if not exists defects text[];
alter table public.listings drop constraint if exists listings_defects_known;
alter table public.listings add constraint listings_defects_known check (defects is null or defects <@ array['spine_stress','creases','corner_wear','tears','stains','writing','staples','detached','cut_out','fading','pages','odor']::text[]);
alter table public.listing_photos drop constraint if exists listing_photos_kind_check;
alter table public.listing_photos add constraint listing_photos_kind_check check (kind is null or kind in ('front','back','spine','interior','defect','closeup','slab_label','other'));

create or replace function public.mkt_listing_photo_gaps(p_listing uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  l public.listings%rowtype;
  slabbed boolean;
  needed text[];
  result text[] := '{}';
  required_kind text;
  count int;
  closeup_index int := 0;
begin
  select * into l from public.listings where id = p_listing;
  if not found then return null; end if;
  slabbed := nullif(btrim(coalesce(l.slab_company,'')),'') is not null;
  needed := case when slabbed then array['front','back','slab_label'] else array['front','back','spine','interior'] end;
  if not slabbed and l.price_cents >= 10000 then needed := needed || array['closeup','closeup']; end if;
  foreach required_kind in array needed loop
    if required_kind = 'closeup' then
      closeup_index := closeup_index + 1;
      count := (select count(*) from public.listing_photos where collection_id = l.collection_id and moderation = 'ok' and kind in ('closeup','defect'));
      if count < closeup_index then result := result || required_kind; end if;
    elsif not exists (select 1 from public.listing_photos lp where lp.collection_id = l.collection_id and lp.moderation = 'ok' and lp.kind = required_kind) then
      result := result || required_kind;
    end if;
  end loop;
  return result;
end
$$;

create or replace function public.mkt_listing_checkout_block(p_listing uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  l public.listings%rowtype;
  s public.seller_accounts%rowtype;
  cfg jsonb := public.mkt_seller_config();
  active_count int;
  open_cents bigint;
  slabbed boolean;
begin
  select * into l from public.listings where id = p_listing;
  if not found or l.status <> 'active' then return 'not_active'; end if;
  if l.price_cents is null then return 'not_priced'; end if;
  select * into s from public.seller_accounts where user_id = l.seller_id;
  if not found or not s.charges_enabled or not s.details_submitted or s.livemode <> public.mkt_checkout_livemode() then return 'seller_not_onboarded'; end if;
  if s.payouts_frozen or s.tier in ('limited','suspended') then return 'seller_restricted'; end if;
  if not exists (select 1 from public.seller_promises where user_id = l.seller_id and version = public.mkt_seller_promise_version()) then return 'needs_promise'; end if;
  if l.grade_numeric is null and nullif(btrim(coalesce(l.condition,'')),'') is null then return 'needs_condition'; end if;
  if l.shipping_cents is null then return 'needs_shipping'; end if;
  if nullif(btrim(coalesce(l.slab_company,'')),'') is not null and nullif(btrim(coalesce(l.slab_cert_number,'')),'') is null then return 'slab_needs_cert'; end if;
  slabbed := nullif(btrim(coalesce(l.slab_company,'')),'') is not null;
  if l.created_at < '2026-12-24T06:00:00Z'::timestamptz and now() < '2027-01-07T06:00:00Z'::timestamptz then
    if l.price_cents >= (cfg->>'photos_required_cents')::int and not (exists(select 1 from public.listing_photos where collection_id = l.collection_id and moderation = 'ok' and kind = 'front') and exists(select 1 from public.listing_photos where collection_id = l.collection_id and moderation = 'ok' and kind = 'back')) then return 'needs_photos'; end if;
  else
    if cardinality(public.mkt_listing_photo_gaps(l.id)) > 0 then return 'needs_photos'; end if;
    if not slabbed and l.defects is null then return 'needs_defect_check'; end if;
  end if;
  if s.tier = 'new' and l.price_cents > (cfg->>'new_seller_max_price_cents')::int then return 'new_seller_price_cap'; end if;
  if s.tier = 'new' then
    select count(*) into active_count from public.listings where seller_id = l.seller_id and status = 'active' and price_cents is not null;
    if active_count > (cfg->>'new_seller_max_listings')::int then return 'new_seller_listing_cap'; end if;
    select coalesce(sum(total_cents), 0) into open_cents from public.orders where seller_id = l.seller_id and status in ('created','awaiting_payment','paid');
    if open_cents + l.price_cents + coalesce(l.shipping_cents, 0) > (cfg->>'new_seller_max_open_cents')::int then return 'new_seller_open_order_cap'; end if;
  end if;
  return null;
end
$$;

revoke all on table public.seller_promises from public, anon, authenticated;
grant select on table public.seller_promises to authenticated;
revoke all on function public.mkt_seller_promise_version() from public, anon, authenticated;
revoke all on function public.mkt_photo_rule() from public, anon, authenticated;
revoke all on function public.mkt_listing_photo_gaps(uuid) from public, anon, authenticated;
revoke all on function public.mkt_listing_checkout_block(uuid) from public, anon, authenticated;
grant execute on function public.mkt_seller_promise_version() to service_role;
grant execute on function public.mkt_photo_rule() to service_role;
grant execute on function public.mkt_listing_photo_gaps(uuid) to service_role;
grant execute on function public.mkt_listing_checkout_block(uuid) to service_role;

commit;

-- Rollback:
-- Recreate public.mkt_listing_checkout_block from migration 0124, including its
-- original front/back photo check, then drop mkt_listing_photo_gaps,
-- mkt_photo_rule, mkt_seller_promise_version and seller_promises. Drop the
-- listings_defects_known constraint and listings.defects column, and restore
-- listing_photos_kind_check without closeup.
