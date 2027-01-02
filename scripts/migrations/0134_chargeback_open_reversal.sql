-- 0134: take the seller's share back when a card chargeback opens.

begin;

create or replace function public.mkt_order_seller_owed(p_order uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select greatest(
    0,
    o.seller_net_cents - least(
      o.seller_net_cents,
      (
        coalesce((
          select sum(round(r.amount_cents::numeric * o.seller_net_cents / nullif(o.total_cents, 0)))
          from public.order_refunds r
          where r.order_id = o.id and r.status = 'succeeded'
        ), 0)
        + coalesce((
          select sum(round(coalesce(d.amount_cents, o.total_cents - o.refunded_cents)::numeric * o.seller_net_cents / nullif(o.total_cents, 0)))
          from public.order_disputes d
          where d.order_id = o.id and d.kind = 'chargeback' and d.status = 'open'
        ), 0)
      )::int
    )
  )::int
  from public.orders o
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
  was_transferred boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if o.stripe_transfer_id = p_transfer_id then return o; end if;
  if o.status <> 'completed' or (o.stripe_transfer_id is not null and public.mkt_order_payout_due(p_order) <= 0) then
    raise exception 'order cannot be transferred' using errcode = '55000';
  end if;
  due := public.mkt_order_payout_due(p_order);
  if due <= 0 then raise exception 'order has no payout due' using errcode = '55000'; end if;
  was_transferred := o.stripe_transfer_id is not null;
  before_row := to_jsonb(o) - 'ship_to';
  update public.orders
  set stripe_transfer_id = p_transfer_id,
      transferred_cents = transferred_cents + due,
      transferred_at = now()
  where id = p_order
  returning * into o;
  insert into public.marketplace_audit_log (actor_role, entity, entity_id, action, before, after, stripe_event_id)
  values ('system', 'order', o.id, case when was_transferred then 'retransferred' else 'transferred' end,
    before_row, to_jsonb(o) - 'ship_to', p_stripe_event_id);
  return o;
end
$$;

revoke all on function public.mkt_order_seller_owed(uuid) from public, anon, authenticated;
revoke all on function public.mkt_payout_due(int) from public, anon, authenticated;
revoke all on function public.order_mark_transferred(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mkt_order_seller_owed(uuid), public.mkt_payout_due(int), public.order_mark_transferred(uuid, text, text) to service_role;

commit;

-- Rollback:
-- Restore each function from its previous migration: mkt_order_seller_owed and
-- mkt_payout_due from 0128_marketplace_reversals_returns.sql, and
-- order_mark_transferred from 0124_marketplace_money_safety.sql.
