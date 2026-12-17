-- 0126_seller_sales.sql
-- Sales (Dec 17, 2026, Tony: "maybe a user wants to put their books on sale
-- for a couple weeks or offer a black friday sale... and send that message!").
--
-- A seller runs one sale at a time: a name, a percent off, a start and an
-- end (at most 60 days), over every priced listing or a chosen set. When it
-- starts, each listing's price is copied to regular_price_cents and
-- price_cents drops by the percent (never below $1); when it ends, the
-- regular price comes back. Checkout, orders and payouts keep reading
-- price_cents exactly as before, so no money code changes. A listing that
-- sells during the sale keeps its sale price. A seller who edits a price
-- during the sale takes that book out of it (PATCH /api/listings/[id]).
--
-- mkt_sales_sweep() starts due sales and ends finished ones; the
-- marketplace sweep (every 15 minutes) calls it. Announcements to followers
-- and to members with those books on their wantlist are notification rows
-- of kind seller_sale, written by the app (src/lib/sellerSalesServer.js).
--
-- migration-check: allow UPDATE listings appears only inside the sale functions, scoped to one seller's listings for one sale.

begin;

create table if not exists public.seller_sales (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  percent_off int not null check (percent_off between 5 and 90),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- null = every priced listing the seller has when the sale starts
  listing_ids uuid[] check (listing_ids is null or cardinality(listing_ids) between 1 and 2000),
  status text not null default 'scheduled' check (status in ('scheduled', 'live', 'ended', 'cancelled')),
  announce boolean not null default true,
  announced_at timestamptz,
  listing_count int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint seller_sales_window check (ends_at > starts_at and ends_at <= starts_at + interval '60 days')
);

create unique index if not exists seller_sales_one_open
  on public.seller_sales (seller_id) where status in ('scheduled', 'live');
create index if not exists seller_sales_due
  on public.seller_sales (status, starts_at, ends_at) where status in ('scheduled', 'live');

alter table public.seller_sales enable row level security;
revoke all on public.seller_sales from anon, authenticated;
grant select on public.seller_sales to authenticated;
drop policy if exists seller_sales_select_own on public.seller_sales;
create policy seller_sales_select_own on public.seller_sales
  for select to authenticated using (auth.uid() = seller_id);

alter table public.listings add column if not exists sale_id uuid references public.seller_sales(id) on delete set null;
alter table public.listings add column if not exists regular_price_cents int4
  check (regular_price_cents is null or regular_price_cents between 100 and 10000000);
create index if not exists listings_sale_idx on public.listings (sale_id) where sale_id is not null;

-- Start one sale now. Returns how many listings it marked down.
create or replace function public.mkt_sale_start(p_sale uuid)
returns int
language plpgsql
set search_path = public
as $$
declare
  s public.seller_sales%rowtype;
  n int := 0;
begin
  select * into s from public.seller_sales where id = p_sale for update;
  if not found or s.status <> 'scheduled' then return 0; end if;
  if s.ends_at <= now() then
    update public.seller_sales set status = 'ended', listing_count = 0, updated_at = now() where id = p_sale;
    return 0;
  end if;
  perform 1 from public.listings
   where seller_id = s.seller_id and status in ('draft', 'active') and price_cents is not null and sale_id is null
     and (s.listing_ids is null or id = any(s.listing_ids))
   order by id
   for update;
  update public.listings
     set regular_price_cents = price_cents,
         price_cents = greatest(100, round(price_cents * (100 - s.percent_off) / 100.0)::int),
         sale_id = s.id,
         updated_at = now()
   where seller_id = s.seller_id and status in ('draft', 'active') and price_cents is not null and sale_id is null
     and (s.listing_ids is null or id = any(s.listing_ids));
  get diagnostics n = row_count;
  update public.seller_sales
     set status = 'live', starts_at = least(starts_at, now()), listing_count = n, updated_at = now()
   where id = p_sale;
  return n;
end;
$$;

-- End (or cancel) one sale: regular prices come back on every listing still
-- in it that hasn't sold. Returns how many listings it restored.
create or replace function public.mkt_sale_end(p_sale uuid, p_status text default 'ended')
returns int
language plpgsql
set search_path = public
as $$
declare
  s public.seller_sales%rowtype;
  n int := 0;
begin
  if p_status not in ('ended', 'cancelled') then raise exception 'bad status' using errcode = '22023'; end if;
  select * into s from public.seller_sales where id = p_sale for update;
  if not found or s.status not in ('scheduled', 'live') then return 0; end if;
  perform 1 from public.listings where sale_id = p_sale order by id for update;
  update public.listings
     set price_cents = regular_price_cents,
         regular_price_cents = null,
         sale_id = null,
         updated_at = now()
   where sale_id = p_sale and status <> 'sold' and regular_price_cents is not null;
  get diagnostics n = row_count;
  update public.seller_sales
     set status = p_status,
         ends_at = case when ends_at > now() then greatest(now(), starts_at + interval '1 second') else ends_at end,
         updated_at = now()
   where id = p_sale;
  return n;
end;
$$;

-- Every 15 minutes from the marketplace sweep: end finished sales first
-- (a seller's next sale can then start), then start due ones.
create or replace function public.mkt_sales_sweep()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  r record;
  ended int := 0;
  started int := 0;
begin
  for r in select id from public.seller_sales where status = 'live' and ends_at <= now() order by ends_at loop
    perform public.mkt_sale_end(r.id, 'ended');
    ended := ended + 1;
  end loop;
  for r in select id from public.seller_sales where status = 'scheduled' and starts_at <= now() order by starts_at loop
    perform public.mkt_sale_start(r.id);
    started := started + 1;
  end loop;
  return jsonb_build_object('ended', ended, 'started', started);
end;
$$;

revoke all on function public.mkt_sale_start(uuid) from public, anon, authenticated;
revoke all on function public.mkt_sale_end(uuid, text) from public, anon, authenticated;
revoke all on function public.mkt_sales_sweep() from public, anon, authenticated;
grant execute on function public.mkt_sale_start(uuid) to service_role;
grant execute on function public.mkt_sale_end(uuid, text) to service_role;
grant execute on function public.mkt_sales_sweep() to service_role;

-- The marketplace read model gains the regular price and the sale's name and
-- end, so browse can show "was $X" and when the sale ends. Columns append
-- at the end, so create or replace keeps every existing reader working.
create or replace view public.marketplace_listings
with (security_invoker = on) as
select
  l.id, l.seller_id, l.collection_id, l.gcd_issue_id, l.status,
  l.series_title, l.issue_number, l.release_year, l.publisher, l.variant_label, l.cover_path,
  l.condition, l.grade_numeric, l.slab_company, l.slab_cert_number,
  l.price_cents, l.accepts_offers, l.shipping_cents,
  l.created_at,
  p.username as seller_username,
  uc.market_value, uc.auto_market_value, uc.auto_market_value_n,
  case when s.id is not null then l.regular_price_cents end as regular_price_cents,
  s.name as sale_name,
  s.ends_at as sale_ends_at
from public.listings l
join public.profiles p on p.id = l.seller_id
join public.user_collections uc on uc.id = l.collection_id
left join public.seller_sales s on s.id = l.sale_id and s.status = 'live'
where l.status = 'active'
  and p.username is not null
  and p.is_public is not false
  and p.show_for_sale is not false;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'comment', 'reply', 'mention', 'review', 'trade_match', 'wantlist_for_sale', 'follow',
  'review_queue', 'request_done', 'seller_sale'
));

commit;

-- Check (expect seller_sales true, 2 listing columns, 3 functions, view has sale_name, constraint has seller_sale):
-- select to_regclass('public.seller_sales') is not null as seller_sales,
--   (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'listings' and column_name in ('sale_id', 'regular_price_cents')) as listing_columns,
--   (select count(*) from pg_proc where proname in ('mkt_sale_start', 'mkt_sale_end', 'mkt_sales_sweep')) as functions,
--   (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'marketplace_listings' and column_name = 'sale_name') as view_column,
--   (select pg_get_constraintdef(oid) like '%seller_sale%' from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_kind_check') as kind;

-- Rollback:
-- begin;
-- update public.listings set price_cents = regular_price_cents, regular_price_cents = null, sale_id = null, updated_at = now()
--   where sale_id is not null and status <> 'sold' and regular_price_cents is not null;
-- delete from public.notifications where kind = 'seller_sale';
-- alter table public.notifications drop constraint if exists notifications_kind_check;
-- alter table public.notifications add constraint notifications_kind_check check (kind in (
--   'comment', 'reply', 'mention', 'review', 'trade_match', 'wantlist_for_sale', 'follow', 'review_queue', 'request_done'));
-- drop view public.marketplace_listings;
-- create view public.marketplace_listings with (security_invoker = on) as
--   select l.id, l.seller_id, l.collection_id, l.gcd_issue_id, l.status, l.series_title, l.issue_number, l.release_year,
--     l.publisher, l.variant_label, l.cover_path, l.condition, l.grade_numeric, l.slab_company, l.slab_cert_number,
--     l.price_cents, l.accepts_offers, l.shipping_cents, l.created_at, p.username as seller_username,
--     uc.market_value, uc.auto_market_value, uc.auto_market_value_n
--   from public.listings l join public.profiles p on p.id = l.seller_id join public.user_collections uc on uc.id = l.collection_id
--   where l.status = 'active' and p.username is not null and p.is_public is not false and p.show_for_sale is not false;
-- drop function if exists public.mkt_sales_sweep();
-- drop function if exists public.mkt_sale_end(uuid, text);
-- drop function if exists public.mkt_sale_start(uuid);
-- alter table public.listings drop column if exists regular_price_cents;
-- alter table public.listings drop column if exists sale_id;
-- drop table if exists public.seller_sales;
-- commit;
