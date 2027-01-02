-- 0135: newer-seller caps, payout reserve, flagged-order holds, and Stripe payout schedules.

begin;

create or replace function public.mkt_seller_config() returns jsonb
language sql immutable as $$
  select '{"photos_required_cents":10000,"new_seller_max_price_cents":100000,"new_seller_max_listings":100,"new_seller_max_open_cents":250000,"promote_after_completed_orders":25,"new_seller_hold_days":14,"bank_change_hold_days":7,"reserve_bps":1000,"reserve_days":120,"stripe_payout_delay_days_new":14}'::jsonb
$$;

create or replace function public.mkt_order_payout_due(p_order uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select case when exists (
    select 1 from public.order_disputes d where d.order_id = o.id and d.status = 'open'
  ) or exists (
    select 1 from public.order_returns r where r.order_id = o.id and r.status in ('return_requested','return_authorized','return_shipped','returned')
  ) then 0 else greatest(
    0,
    (
      case when s.tier = 'new'
        and now() < o.completed_at + make_interval(days => (public.mkt_seller_config()->>'reserve_days')::int)
        then public.mkt_order_seller_owed(o.id)
          - round(public.mkt_order_seller_owed(o.id)::numeric * (public.mkt_seller_config()->>'reserve_bps')::numeric / 10000)::int
        else public.mkt_order_seller_owed(o.id)
      end
    ) - coalesce(o.transferred_cents, 0)
  ) end
  from public.orders o
  left join public.seller_accounts s on s.user_id = o.seller_id
  where o.id = p_order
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
    and o.stripe_charge_id is not null
    and not exists (
      select 1 from public.order_disputes d
      where d.order_id = o.id and d.status = 'open'
    )
    and not exists (
      select 1
      from public.order_disputes d2
      join public.orders o2 on o2.id = d2.order_id
      where o2.seller_id = o.seller_id
        and d2.kind = 'chargeback'
        and d2.status = 'open'
    )
    and not exists (
      select 1 from public.order_returns r
      where r.order_id = o.id
        and r.status in ('return_requested','return_authorized','return_shipped','returned')
    )
    and not exists (
      select 1 from public.order_flags f
      where f.order_id = o.id
        and f.kind = 'shared_card'
        and f.resolved_at is null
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

alter table public.seller_accounts
  add column if not exists stripe_payout_delay text
  check (stripe_payout_delay is null or stripe_payout_delay in ('14','minimum'));

create or replace function public.mkt_sellers_needing_payout_schedule(p_limit int default 50)
returns table(user_id uuid, stripe_account_id text, livemode boolean, want text)
language sql
stable
security definer
set search_path = public
as $$
  select s.user_id, s.stripe_account_id, s.livemode,
    case when s.tier = 'new' then '14' else 'minimum' end as want
  from public.seller_accounts s
  where s.stripe_account_id is not null
    and s.livemode = public.mkt_checkout_livemode()
    and (case when s.tier = 'new' then '14' else 'minimum' end) is distinct from s.stripe_payout_delay
  order by s.user_id
  limit greatest(0, least(coalesce(p_limit, 50), 200))
$$;

create or replace function public.mkt_mark_payout_schedule(p_user uuid, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_value not in ('14', 'minimum') then
    raise exception 'invalid payout schedule' using errcode = '22023';
  end if;
  update public.seller_accounts
  set stripe_payout_delay = p_value, updated_at = now()
  where user_id = p_user;
  if not found then
    raise exception 'seller account not found' using errcode = 'P0002';
  end if;
  insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, after)
  values ('system', 'seller', p_user, 'stripe_payout_schedule_set', to_jsonb(p_value));
end
$$;

revoke all on function public.mkt_seller_config() from public, anon, authenticated;
revoke all on function public.mkt_order_payout_due(uuid) from public, anon, authenticated;
revoke all on function public.mkt_payout_due(int) from public, anon, authenticated;
revoke all on function public.mkt_sellers_needing_payout_schedule(int) from public, anon, authenticated;
revoke all on function public.mkt_mark_payout_schedule(uuid, text) from public, anon, authenticated;
grant execute on function public.mkt_seller_config(), public.mkt_order_payout_due(uuid), public.mkt_payout_due(int), public.mkt_sellers_needing_payout_schedule(int), public.mkt_mark_payout_schedule(uuid, text) to service_role;

commit;

-- Rollback:
-- Restore mkt_seller_config() from 0070_stripe_events_payouts.sql, mkt_order_payout_due()
-- from 0128_marketplace_reversals_returns.sql, and mkt_payout_due() from
-- 0134_chargeback_open_reversal.sql. Drop mkt_sellers_needing_payout_schedule(),
-- mkt_mark_payout_schedule(), and stripe_payout_delay.
