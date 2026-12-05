-- Marketplace money safety: paid-order shipping deadlines, refund-aware
-- payouts, and seller restrictions. Applied after the live transition patch.
-- The transition parity test reads this canonical final edge list. The
-- executable function body below is patched from the latest multi-item body.
-- TRANSITION_VALUES_BEGIN
-- ('created','awaiting_payment','system'), ('created','cancelled','buyer'), ('created','cancelled','seller'), ('created','cancelled','system'),
-- ('awaiting_payment','cancelled','buyer'), ('awaiting_payment','cancelled','seller'), ('awaiting_payment','cancelled','system'), ('awaiting_payment','paid','stripe'),
-- ('cancelled','refunded','stripe'), ('paid','shipped','seller'), ('paid','refunded','seller'), ('paid','refunded','admin'), ('paid','refunded','system'), ('paid','refunded','stripe'),
-- ('shipped','delivered','buyer'), ('shipped','delivered','system'), ('delivered','completed','system'),
-- ('shipped','disputed','buyer'), ('shipped','disputed','stripe'), ('delivered','disputed','buyer'), ('delivered','disputed','stripe'),
-- ('paid','disputed','buyer'), ('paid','disputed','stripe'), ('completed','disputed','stripe'), ('disputed','completed','admin'), ('disputed','completed','stripe'),
-- ('disputed','refunded','admin'), ('disputed','refunded','system'), ('disputed','refunded','stripe'), ('shipped','refunded','admin'), ('shipped','refunded','stripe'),
-- ('delivered','refunded','admin'), ('delivered','refunded','stripe'), ('completed','refunded','admin'), ('completed','refunded','stripe')
-- TRANSITION_VALUES_END

begin;

alter table public.orders add column if not exists ship_by_at timestamptz;
alter table public.orders add column if not exists shipping_late_at timestamptz;
alter table public.orders add column if not exists transferred_cents int4 not null default 0 check (transferred_cents >= 0);
grant select (ship_by_at, shipping_late_at, transferred_cents) on public.orders to authenticated;

create or replace function public.mkt_ship_by_at(p_paid_at timestamptz)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  local_day date := (p_paid_at at time zone 'America/Chicago')::date;
  left_days int := 3;
begin
  if p_paid_at is null then return null; end if;
  while left_days > 0 loop
    local_day := local_day + 1;
    if extract(isodow from local_day) between 1 and 5 then
      left_days := left_days - 1;
    end if;
  end loop;
  return ((local_day + 1)::timestamp at time zone 'America/Chicago') - interval '1 microsecond';
end
$$;

-- Existing paid orders receive the same deadline as newly paid orders.
update public.orders
set ship_by_at = public.mkt_ship_by_at(paid_at)
where paid_at is not null
  and ship_by_at is null;

create index if not exists orders_paid_ship_by_idx
  on public.orders (ship_by_at, id)
  where status = 'paid';

-- A refund is shared in proportion to the order: the seller gives back
-- seller_net / total of each refunded cent and the platform refunds the rest
-- of its fee. One SQL function, used by payout and tests.
create or replace function public.mkt_order_payout_due(p_order uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select greatest(
    0,
    o.seller_net_cents
      - least(
          o.seller_net_cents,
          round(
            coalesce((
              select sum(r.amount_cents)
              from public.order_refunds r
              where r.order_id = o.id
                and r.status = 'succeeded'
            ), 0)::numeric
            * o.seller_net_cents / nullif(o.total_cents, 0)
          )::int
        )
      - coalesce(o.transferred_cents, 0)
  )::int
  from public.orders o
  where o.id = p_order
$$;

create or replace function public.mkt_seller_can_sell(p_seller uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select exists(
    select 1
    from public.seller_accounts
    where user_id = p_seller
      and charges_enabled
      and details_submitted
      and tier in ('new','established')
      and not payouts_frozen
      and livemode = public.mkt_checkout_livemode()
  )
$$;

create or replace function public.mkt_listing_checkout_block(p_listing uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  l public.listings%rowtype;
  s public.seller_accounts%rowtype;
  cfg jsonb := public.mkt_seller_config();
  active_count int;
  open_cents bigint;
begin
  select * into l from public.listings where id = p_listing;
  if not found or l.status <> 'active' then return 'not_active'; end if;
  if l.price_cents is null then return 'not_priced'; end if;
  select * into s from public.seller_accounts where user_id = l.seller_id;
  if not found or not s.charges_enabled or not s.details_submitted or s.livemode <> public.mkt_checkout_livemode() then return 'seller_not_onboarded'; end if;
  if s.payouts_frozen or s.tier in ('limited','suspended') then return 'seller_restricted'; end if;
  if l.grade_numeric is null and nullif(btrim(coalesce(l.condition,'')),'') is null then return 'needs_condition'; end if;
  if l.shipping_cents is null then return 'needs_shipping'; end if;
  if nullif(btrim(coalesce(l.slab_company,'')),'') is not null and nullif(btrim(coalesce(l.slab_cert_number,'')),'') is null then return 'slab_needs_cert'; end if;
  if l.price_cents >= (cfg->>'photos_required_cents')::int and not (
    exists(select 1 from public.listing_photos where collection_id = l.collection_id and kind = 'front') and
    exists(select 1 from public.listing_photos where collection_id = l.collection_id and kind = 'back')
  ) then return 'needs_photos'; end if;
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

create or replace function public.mkt_payout_due(p_limit int default 50)
returns setof public.orders
language sql
stable
security definer
set search_path = public
as $$
  select o.*
  from public.orders o
  join public.seller_accounts s on s.user_id = o.seller_id
  where o.status = 'completed'
    and o.stripe_transfer_id is null
    and o.transferred_at is null
    and o.stripe_charge_id is not null
    and not exists (
      select 1
      from public.order_disputes d
      where d.order_id = o.id
        and d.status = 'open'
    )
    and o.livemode = public.mkt_checkout_livemode()
    and s.payouts_enabled
    and not s.payouts_frozen
    and s.tier not in ('limited', 'suspended')
    and public.mkt_order_payout_due(o.id) > 0
    and now() >= greatest(
      o.completed_at,
      case when s.tier = 'new'
        then o.paid_at + make_interval(days => (public.mkt_seller_config()->>'new_seller_hold_days')::int)
        else o.completed_at
      end,
      coalesce(
        s.bank_changed_at + make_interval(days => (public.mkt_seller_config()->>'bank_change_hold_days')::int),
        '-infinity'::timestamptz
      )
    )
  order by o.completed_at
  limit greatest(0, least(coalesce(p_limit, 50), 200))
$$;

create or replace function public.order_mark_transferred(
  p_order uuid,
  p_transfer_id text,
  p_stripe_event_id text default null
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders%rowtype;
  before_row jsonb;
  due int;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if o.stripe_transfer_id = p_transfer_id then return o; end if;
  if o.status <> 'completed' or o.stripe_transfer_id is not null then
    raise exception 'order cannot be transferred' using errcode = '55000';
  end if;
  due := public.mkt_order_payout_due(p_order);
  if due <= 0 then raise exception 'order has no payout due' using errcode = '55000'; end if;
  before_row := to_jsonb(o) - 'ship_to';
  update public.orders
  set stripe_transfer_id = p_transfer_id,
      transferred_cents = transferred_cents + due,
      transferred_at = now()
  where id = p_order
  returning * into o;
  insert into public.marketplace_audit_log (actor_role, entity, entity_id, action, before, after, stripe_event_id)
  values ('system', 'order', o.id, 'transferred', before_row, to_jsonb(o) - 'ship_to', p_stripe_event_id);
  return o;
end
$$;

create or replace function public.mkt_mark_order_late(p_order uuid)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare result public.orders%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  update public.orders
  set shipping_late_at = now()
  where id = p_order
    and status = 'paid'
    and ship_by_at is not null
    and ship_by_at <= now()
    and shipping_late_at is null
  returning * into result;
  return result;
end
$$;

create or replace function public.mkt_restrict_seller_on_ship_failure(p_seller uuid)
returns public.seller_accounts
language plpgsql
security definer
set search_path = public
as $$
declare
  old_row public.seller_accounts%rowtype;
  result public.seller_accounts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into old_row from public.seller_accounts where user_id = p_seller for update;
  if not found then return null; end if;
  if old_row.tier = 'limited' and old_row.payouts_frozen then return old_row; end if;
  update public.seller_accounts
  set tier = 'limited', payouts_frozen = true, tier_reason = 'auto: paid order not shipped', updated_at = now()
  where user_id = p_seller
  returning * into result;
  insert into public.marketplace_audit_log (actor_role, entity, entity_id, action, before, after)
  values ('system', 'seller', p_seller, 'seller_limited_ship_failure', to_jsonb(old_row), to_jsonb(result));
  return result;
end
$$;

create or replace function public.order_open_dispute(
  p_order uuid,
  p_buyer uuid,
  p_kind text,
  p_reason text
)
returns public.order_disputes
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders%rowtype;
  d public.order_disputes%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if p_buyer is distinct from o.buyer_id then raise exception 'buyer required' using errcode = '42501'; end if;
  if p_kind not in ('not_received', 'not_as_described') then raise exception 'invalid dispute kind' using errcode = '22023'; end if;
  if p_kind = 'not_received' then
    if o.status in ('shipped', 'delivered') then null;
    elsif o.status = 'paid' and o.ship_by_at is not null and o.ship_by_at <= now() then null;
    else raise exception 'dispute window closed' using errcode = '55000'; end if;
  elsif o.status not in ('shipped', 'delivered') then
    raise exception 'dispute window closed' using errcode = '55000';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 10 and 2000 then raise exception 'reason must be 10 to 2000 characters' using errcode = '22023'; end if;
  insert into public.order_disputes (order_id, kind, opened_by, reason_text)
  values (p_order, p_kind, p_buyer, btrim(p_reason)) returning * into d;
  perform public.order_transition(p_order, 'disputed', p_buyer, 'buyer', jsonb_build_object('reason', btrim(p_reason)));
  insert into public.marketplace_audit_log (actor_id, actor_role, entity, entity_id, action, after)
  values (p_buyer, 'buyer', 'dispute', d.id, 'dispute_opened', to_jsonb(d));
  return d;
end
$$;

-- Keep the existing multi-item transition body, adding the paid deadline and
-- the system/Stripe refund authorities without duplicating that long body.
do $$
declare
  body text;
begin
  select prosrc into body
  from pg_proc
  where oid = 'public.order_transition(uuid,text,uuid,text,jsonb,text,text)'::regprocedure;
  -- Live body (0089) lists seller, stripe, admin; older bodies list seller, admin.
  -- Replace whichever is present, never both, so no edge is listed twice.
  if position($old$('paid','refunded','seller'), ('paid','refunded','stripe'), ('paid','refunded','admin'),$old$ in body) > 0 then
    body := replace(body,
      $old$('paid','refunded','seller'), ('paid','refunded','stripe'), ('paid','refunded','admin'),$old$,
      $new$('paid','refunded','seller'), ('paid','refunded','admin'), ('paid','refunded','system'), ('paid','refunded','stripe'),$new$);
  else
    body := replace(body,
      $old$('paid','refunded','seller'), ('paid','refunded','admin'),$old$,
      $new$('paid','refunded','seller'), ('paid','refunded','admin'), ('paid','refunded','system'), ('paid','refunded','stripe'),$new$);
  end if;
  body := replace(body,
    $old$('paid','disputed','stripe'),$old$,
    $new$('paid','disputed','buyer'), ('paid','disputed','stripe'),$new$);
  body := replace(body,
    $old$('disputed','refunded','admin'), ('disputed','refunded','stripe'),$old$,
    $new$('disputed','refunded','admin'), ('disputed','refunded','system'), ('disputed','refunded','stripe'),$new$);
  body := replace(body,
    $old$paid_at = now(), sold_item_id = sold_id,$old$,
    $new$paid_at = now(), ship_by_at = public.mkt_ship_by_at(now()), sold_item_id = sold_id,$new$);
  if body not like '%(''paid'',''refunded'',''system'')%'
    or body like '%(''paid'',''refunded'',''system'')%(''paid'',''refunded'',''system'')%'
    or body not like '%(''paid'',''disputed'',''buyer'')%'
    or body not like '%(''disputed'',''refunded'',''system'')%'
    or body not like '%ship_by_at = public.mkt_ship_by_at(now())%' then
    raise exception 'order_transition money-safety patch did not apply';
  end if;
  execute 'create or replace function public.order_transition(p_order uuid,p_to text,p_actor_id uuid,p_actor_role text,p_payload jsonb default ''{}''::jsonb,p_request_id text default null,p_stripe_event_id text default null) returns public.orders language plpgsql security definer set search_path=public as ' || quote_literal(body);
end
$$;

revoke all on function public.mkt_ship_by_at(timestamptz) from public, anon, authenticated;
revoke all on function public.mkt_order_payout_due(uuid) from public, anon, authenticated;
revoke all on function public.mkt_mark_order_late(uuid) from public, anon, authenticated;
revoke all on function public.mkt_restrict_seller_on_ship_failure(uuid) from public, anon, authenticated;
revoke all on function public.mkt_payout_due(int) from public, anon, authenticated;
revoke all on function public.order_mark_transferred(uuid, text, text) from public, anon, authenticated;
revoke all on function public.order_open_dispute(uuid, uuid, text, text) from public, anon, authenticated;

grant execute on function public.mkt_ship_by_at(timestamptz) to service_role;
grant execute on function public.mkt_order_payout_due(uuid) to service_role;
grant execute on function public.mkt_mark_order_late(uuid) to service_role;
grant execute on function public.mkt_restrict_seller_on_ship_failure(uuid) to service_role;
grant execute on function public.mkt_payout_due(int) to service_role;
grant execute on function public.order_mark_transferred(uuid, text, text) to service_role;
grant execute on function public.order_open_dispute(uuid, uuid, text, text) to service_role;

commit;

-- Rollback:
-- Restore mkt_seller_can_sell, mkt_listing_checkout_block, mkt_payout_due,
-- order_mark_transferred, order_open_dispute, and order_transition from the
-- immediately preceding migration definitions. The additive order columns
-- remain in place, as required for a non-destructive rollback.
