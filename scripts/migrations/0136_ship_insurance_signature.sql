-- 0136: require seller-confirmed insurance and signature for higher-value shipments.

begin;

alter table public.orders
  add column if not exists ship_insured boolean,
  add column if not exists ship_signature boolean;

-- migration-check: allow UPDATE listings appears only inside the recreated order function, releasing one order's reserved copies by id, never as a bulk update.

-- Shipping thresholds live in their own function so the fee config stays untouched.
create or replace function public.mkt_ship_rules_config() returns jsonb language sql immutable security definer set search_path=public as $fn$
 select '{"insurance_required_cents":25000,"signature_required_cents":75000}'::jsonb
$fn$;

create or replace function public.order_transition(p_order uuid, p_to text, p_actor_id uuid, p_actor_role text, p_payload jsonb DEFAULT '{}'::jsonb, p_request_id text DEFAULT NULL::text, p_stripe_event_id text DEFAULT NULL::text)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.orders%rowtype;
  before_row jsonb;
  allowed boolean;
  amount int4;
  cfg jsonb := public.mkt_fee_config();
  ship_cfg jsonb := public.mkt_ship_rules_config();
  sold_id uuid;
  collection_item_id uuid;
  tracking text;
  payment_amount int4;
  payment_livemode boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if p_actor_role is null or p_actor_role not in ('buyer','seller','admin','system','stripe') then raise exception 'invalid actor role' using errcode = '22023'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if p_actor_role = 'buyer' and p_actor_id is distinct from o.buyer_id then raise exception 'buyer required' using errcode = '42501'; end if;
  if p_actor_role = 'seller' and p_actor_id is distinct from o.seller_id then raise exception 'seller required' using errcode = '42501'; end if;
  if o.status = p_to and (p_stripe_event_id is null or p_stripe_event_id = (
    select a.stripe_event_id from public.marketplace_audit_log a where a.entity = 'order' and a.entity_id = o.id
      and a.action like 'transition:%->' || p_to order by a.id desc limit 1
  )) then return o; end if;

  select exists (select 1 from (values
    -- TRANSITION_VALUES_BEGIN
    ('created','awaiting_payment','system'), ('created','cancelled','buyer'), ('created','cancelled','seller'), ('created','cancelled','system'),
    ('awaiting_payment','cancelled','buyer'), ('awaiting_payment','cancelled','seller'), ('awaiting_payment','cancelled','system'), ('awaiting_payment','paid','stripe'),
    ('cancelled','refunded','stripe'), ('paid','shipped','seller'), ('paid','refunded','seller'), ('paid','refunded','admin'), ('paid','refunded','system'), ('paid','refunded','stripe'),
    ('shipped','delivered','buyer'), ('shipped','delivered','system'), ('delivered','completed','system'),
    ('shipped','disputed','buyer'), ('shipped','disputed','stripe'), ('delivered','disputed','buyer'), ('delivered','disputed','stripe'),
    ('paid','disputed','buyer'), ('paid','disputed','stripe'), ('completed','disputed','stripe'), ('disputed','completed','admin'), ('disputed','completed','stripe'),
    ('disputed','refunded','admin'), ('disputed','refunded','system'), ('disputed','refunded','stripe'), ('shipped','refunded','admin'), ('shipped','refunded','stripe'),
    ('delivered','refunded','admin'), ('delivered','refunded','stripe'), ('completed','refunded','admin'), ('completed','refunded','stripe')
    -- TRANSITION_VALUES_END
  ) as t(f,t,r) where t.f = o.status and t.t = p_to and t.r = p_actor_role) into allowed;
  if not allowed then raise exception 'illegal transition % -> % for %', o.status, p_to, p_actor_role using errcode = '55000'; end if;
  before_row := to_jsonb(o) - 'ship_to';

  if p_to = 'awaiting_payment' then
    if nullif(p_payload->>'stripe_checkout_session_id','') is null then raise exception 'stripe checkout session id required' using errcode = '22023'; end if;
    update public.orders set status = p_to, stripe_checkout_session_id = p_payload->>'stripe_checkout_session_id' where id = o.id returning * into o;
  elsif p_to = 'cancelled' then
    update public.orders set status = p_to, cancelled_at = now() where id = o.id returning * into o;
    update public.listings set status='active',reserved_until=null,updated_at=now() where id in (select listing_id from public.order_items where order_id=o.id) and status='reserved';
  elsif p_to = 'paid' then
    begin
      payment_amount := (p_payload->>'amount_total')::int4;
      payment_livemode := (p_payload->>'livemode')::boolean;
    exception when others then
      raise exception 'payment details do not match order' using errcode = '22023';
    end;
    if p_payload->>'stripe_checkout_session_id' is distinct from o.stripe_checkout_session_id
      or payment_amount is distinct from o.total_cents
      or p_payload->>'currency' is distinct from 'usd'
      or payment_livemode is distinct from o.livemode
    then raise exception 'payment details do not match order' using errcode = '22023'; end if;
    perform set_config('cc.order_tx','on',true);
    sold_id:=public.mkt_order_items_paid(o.id,o.seller_id,o.buyer_id);
    update public.orders set status = p_to, paid_at = now(), ship_by_at = public.mkt_ship_by_at(now()), sold_item_id = sold_id,
      stripe_payment_intent_id = nullif(p_payload->>'stripe_payment_intent_id',''),
      stripe_charge_id = nullif(p_payload->>'stripe_charge_id',''), ship_to = p_payload->'ship_to'
      where id = o.id returning * into o;
  elsif p_to = 'shipped' then
    tracking := btrim(coalesce(p_payload->>'tracking_number',''));
    if o.total_cents >= (cfg->>'tracking_required_cents')::int and (char_length(tracking) not between 8 and 40 or tracking !~ '^[A-Za-z0-9 -]+$' or p_payload->>'tracking_carrier' not in ('usps','ups','fedex','dhl','other')) then
      raise exception 'valid tracking is required' using errcode = '22023';
    end if;
    if o.total_cents >= (ship_cfg->>'insurance_required_cents')::int and (p_payload->>'ship_insured')::boolean is not true then
      raise exception 'insurance required' using errcode = '22023';
    end if;
    if o.total_cents >= (ship_cfg->>'signature_required_cents')::int and (p_payload->>'ship_signature')::boolean is not true then
      raise exception 'signature required' using errcode = '22023';
    end if;
    update public.orders set status = p_to, shipped_at = now(), tracking_number = nullif(tracking,''),
      tracking_carrier = nullif(p_payload->>'tracking_carrier',''),
      ship_insured = case when o.total_cents >= (ship_cfg->>'insurance_required_cents')::int and (p_payload->>'ship_insured')::boolean is true then true else null end,
      ship_signature = case when o.total_cents >= (ship_cfg->>'signature_required_cents')::int and (p_payload->>'ship_signature')::boolean is true then true else null end
      where id = o.id returning * into o;
  elsif p_to = 'delivered' then
    if p_actor_role = 'system' and now() < o.shipped_at + make_interval(days => (cfg->>'auto_deliver_days')::int) then raise exception 'auto delivery is not due' using errcode = '22023'; end if;
    perform set_config('cc.order_tx','on', true);
    perform public.mkt_order_items_deliver(o.id,o.buyer_id);
    update public.orders set status = p_to, delivered_at = now(), delivered_by = p_actor_role where id = o.id returning * into o;
  elsif p_to = 'completed' then
    if o.status = 'delivered' and now() < o.delivered_at + make_interval(days => (cfg->>'complete_after_delivery_days')::int) then raise exception 'completion is not due' using errcode = '22023'; end if;
    update public.orders set status = p_to, completed_at = now(), payout_eligible_at = now() where id = o.id returning * into o;
  elsif p_to = 'disputed' then
    if p_actor_role = 'buyer' and (char_length(btrim(coalesce(p_payload->>'reason',''))) not between 1 and 2000) then raise exception 'dispute reason required' using errcode = '22023'; end if;
    update public.orders set status = p_to where id = o.id returning * into o;
  elsif p_to = 'refunded' then
    if o.status = 'cancelled' then
      amount := o.total_cents;
    else
      begin amount := (p_payload->>'amount_cents')::int; exception when others then amount := null; end;
      if amount is null or amount <= 0 then raise exception 'refund amount must be positive' using errcode = '22023'; end if;
    end if;
    if p_actor_role = 'seller' and amount <> o.total_cents then raise exception 'seller refund must be full' using errcode = '22023'; end if;
    if o.refunded_cents + amount > o.total_cents then raise exception 'refund exceeds order total' using errcode = '22023'; end if;
    update public.orders set refunded_cents = refunded_cents + amount,
      status = case when refunded_cents + amount = total_cents then 'refunded' when status = 'disputed' and p_actor_role = 'admin' then 'completed' else status end,
      refunded_at = case when refunded_cents + amount = total_cents then now() else refunded_at end,
      completed_at = case when refunded_cents + amount < total_cents and status = 'disputed' and p_actor_role = 'admin' then now() else completed_at end
      where id = o.id returning * into o;
    if o.status = 'refunded' and o.delivered_at is null and o.sold_item_id is not null then
      perform set_config('cc.order_tx','on', true);
      perform public.mkt_order_items_refund(o.id, o.shipped_at is null);
    end if;
    if o.status = 'refunded' then
      with closed as (
        update public.order_disputes
        set status = 'resolved_buyer', resolution_note = 'Refunded in full', resolved_at = now()
        where order_id = o.id and status = 'open' and kind = 'not_received'
        returning *
      )
      insert into public.marketplace_audit_log (actor_id, actor_role, entity, entity_id, action, after, stripe_event_id)
      select p_actor_id, p_actor_role, 'dispute', closed.id, 'dispute_closed_by_refund', to_jsonb(closed), p_stripe_event_id from closed;
      if found then perform public.mkt_apply_dispute_standing(o.seller_id); end if;
    end if;
  end if;
  insert into public.marketplace_audit_log (actor_id, actor_role, entity, entity_id, action, before, after, request_id, stripe_event_id)
    values (p_actor_id, p_actor_role, 'order', o.id, 'transition:' || (before_row->>'status') || '->' || p_to,
      before_row, to_jsonb(o) - 'ship_to', p_request_id, p_stripe_event_id);
  return o;
end;
$function$;

revoke all on function public.mkt_ship_rules_config() from public, anon, authenticated;
grant execute on function public.mkt_ship_rules_config() to service_role;
revoke all on function public.order_transition(uuid,text,uuid,text,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.order_transition(uuid,text,uuid,text,jsonb,text,text) to service_role;

commit;

-- Rollback:
-- alter table public.orders drop column if exists ship_insured, drop column if exists ship_signature;
-- drop function if exists public.mkt_ship_rules_config();
-- restore public.order_transition(...) from scripts/migrations/0130_unshipped_refund_claims.sql;
-- keep the grants above exactly as they were in 0130.
