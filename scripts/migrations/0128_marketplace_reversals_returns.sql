-- Marketplace transfer reversals and not-as-described returns.
-- Refunds and chargebacks share one seller-owed calculation. Seller-provided
-- return labels are stored privately and never exposed through the table grant.

begin;

alter table public.order_disputes
  add column if not exists amount_cents int4 check (amount_cents is null or amount_cents > 0);

create table if not exists public.order_returns (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  dispute_id uuid not null unique references public.order_disputes(id) on delete restrict,
  status text not null default 'return_requested' check (status in ('return_requested','return_authorized','return_shipped','returned','refunded','return_exception')),
  label_path text,
  return_deadline_at timestamptz,
  carrier text check (carrier in ('usps','ups','fedex','dhl','other')),
  tracking_number text,
  exception_reason text,
  admin_escalated_at timestamptz,
  requested_at timestamptz not null default now(),
  authorized_at timestamptz,
  shipped_at timestamptz,
  received_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.order_transfer_reversals (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  transfer_id text,
  stripe_reversal_id text unique,
  amount_cents int4 not null check (amount_cents >= 0),
  cause_kind text not null check (cause_kind in ('refund','dispute')),
  cause_id text not null,
  status text not null default 'pending' check (status in ('pending','succeeded','failed')),
  error text,
  attempts int4 not null default 0 check (attempts >= 0),
  next_retry_at timestamptz,
  last_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cause_kind, cause_id)
);

create index if not exists order_returns_order_idx on public.order_returns(order_id, created_at desc);
create index if not exists order_returns_overdue_idx on public.order_returns(status, return_deadline_at, shipped_at);
create index if not exists order_transfer_reversals_retry_idx on public.order_transfer_reversals(status, next_retry_at, updated_at);

alter table public.order_returns enable row level security;
alter table public.order_transfer_reversals enable row level security;
drop policy if exists order_returns_parties_select on public.order_returns;
create policy order_returns_parties_select on public.order_returns for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id and auth.uid() in (o.buyer_id, o.seller_id)));
revoke all on public.order_returns, public.order_transfer_reversals from anon, authenticated;
grant all on public.order_returns, public.order_transfer_reversals to service_role;
grant select (
  id, order_id, dispute_id, status, return_deadline_at, carrier, tracking_number,
  exception_reason, admin_escalated_at, requested_at, authorized_at,
  shipped_at, received_at, refunded_at, created_at, updated_at
) on public.order_returns to authenticated;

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
        coalesce((select sum(round(r.amount_cents::numeric * o.seller_net_cents / nullif(o.total_cents, 0))) from public.order_refunds r where r.order_id = o.id and r.status = 'succeeded'), 0)
      )::int
    )
  )::int
  from public.orders o
  where o.id = p_order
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
  ) then 0 else greatest(0, public.mkt_order_seller_owed(o.id) - coalesce(o.transferred_cents, 0)) end
  from public.orders o
  where o.id = p_order
$$;

create or replace function public.mkt_transfer_reversal_due(p_order uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select greatest(0, coalesce(o.transferred_cents, 0) - public.mkt_order_seller_owed(o.id))::int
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
    and o.stripe_transfer_id is null
    and o.transferred_at is null
    and o.stripe_charge_id is not null
    and not exists (
      select 1
      from public.order_disputes d
      where d.order_id = o.id
        and d.status = 'open'
    )
    and not exists (
      select 1
      from public.order_returns r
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

create or replace function public.mkt_prepare_transfer_reversal(
  p_order uuid,
  p_cause_kind text,
  p_cause_id text
)
returns public.order_transfer_reversals
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders%rowtype;
  r public.order_transfer_reversals%rowtype;
  due int;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if p_cause_kind not in ('refund','dispute') or nullif(btrim(coalesce(p_cause_id, '')), '') is null then raise exception 'valid reversal cause required' using errcode = '22023'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select * into r from public.order_transfer_reversals where cause_kind = p_cause_kind and cause_id = p_cause_id for update;
  if found then
    if r.status = 'failed' and coalesce(r.next_retry_at, now()) <= now() then
      update public.order_transfer_reversals set status = 'pending', next_retry_at = null, updated_at = now() where id = r.id returning * into r;
    end if;
    return r;
  end if;
  due := public.mkt_transfer_reversal_due(p_order);
  insert into public.order_transfer_reversals(order_id, transfer_id, amount_cents, cause_kind, cause_id, status)
  values(p_order, o.stripe_transfer_id, due, p_cause_kind, p_cause_id, case when due = 0 then 'succeeded' else 'pending' end)
  returning * into r;
  return r;
end
$$;

create or replace function public.mkt_complete_transfer_reversal(
  p_reversal uuid,
  p_stripe_reversal_id text
)
returns public.order_transfer_reversals
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.order_transfer_reversals%rowtype;
  o public.orders%rowtype;
  before_order jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into r from public.order_transfer_reversals where id = p_reversal for update;
  if not found then raise exception 'reversal not found' using errcode = 'P0002'; end if;
  if r.status = 'succeeded' then return r; end if;
  select * into o from public.orders where id = r.order_id for update;
  if r.amount_cents > coalesce(o.transferred_cents, 0) then raise exception 'reversal exceeds transferred amount' using errcode = '55000'; end if;
  before_order := to_jsonb(o) - 'ship_to';
  update public.orders set transferred_cents = transferred_cents - r.amount_cents where id = o.id returning * into o;
  update public.order_transfer_reversals
  set status = 'succeeded', stripe_reversal_id = coalesce(p_stripe_reversal_id, stripe_reversal_id), error = null, next_retry_at = null, updated_at = now()
  where id = r.id returning * into r;
  if r.cause_kind = 'refund' then
    update public.order_refunds set transfer_reversal_id = r.stripe_reversal_id where stripe_refund_id = r.cause_id;
  end if;
  insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, before, after)
  values('system', 'order', o.id, 'transfer_reversal_succeeded', before_order, to_jsonb(o) - 'ship_to');
  return r;
end
$$;

create or replace function public.mkt_fail_transfer_reversal(
  p_reversal uuid,
  p_error text
)
returns public.order_transfer_reversals
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.order_transfer_reversals%rowtype;
  o public.orders%rowtype;
  seller public.seller_accounts%rowtype;
  before_seller jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into r from public.order_transfer_reversals where id = p_reversal for update;
  if not found then raise exception 'reversal not found' using errcode = 'P0002'; end if;
  if r.status = 'succeeded' then return r; end if;
  select * into o from public.orders where id = r.order_id for update;
  select * into seller from public.seller_accounts where user_id = o.seller_id for update;
  before_seller := to_jsonb(seller);
  update public.order_transfer_reversals
  set status = 'failed', error = left(coalesce(p_error, 'Stripe transfer reversal failed'), 2000), attempts = attempts + 1,
      last_attempt_at = now(), next_retry_at = now() + case
        when attempts = 0 then interval '5 minutes'
        when attempts = 1 then interval '10 minutes'
        when attempts = 2 then interval '20 minutes'
        when attempts = 3 then interval '40 minutes'
        when attempts = 4 then interval '80 minutes'
        else interval '1 day'
      end, updated_at = now()
  where id = r.id returning * into r;
  update public.seller_accounts set payouts_frozen = true, updated_at = now() where user_id = o.seller_id returning * into seller;
  insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, before, after)
  values('system', 'seller', o.seller_id, 'payouts_frozen_reversal_failed', before_seller, to_jsonb(seller));
  insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, after)
  values('system', 'order', o.id, 'transfer_reversal_failed', to_jsonb(r));
  return r;
end
$$;

drop function if exists public.order_record_refund(uuid, int, text, uuid, text, text, text, int);
create or replace function public.order_record_refund(
  p_order uuid, p_amount int, p_reason text, p_actor uuid, p_actor_role text,
  p_stripe_refund_id text, p_transfer_reversal_id text
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders%rowtype;
  existing public.order_refunds%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if p_actor_role not in ('seller', 'admin', 'system', 'stripe') then raise exception 'invalid actor role' using errcode = '22023'; end if;
  if p_amount is null or p_amount <= 0
    or char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'valid refund amount and reason required' using errcode = '22023'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if p_stripe_refund_id is not null then select * into existing from public.order_refunds where stripe_refund_id = p_stripe_refund_id; end if;
  if existing.id is not null then return o; end if;
  if o.refunded_cents + p_amount > o.total_cents then raise exception 'refund exceeds order total' using errcode = '22023'; end if;
  insert into public.order_refunds(order_id, stripe_refund_id, amount_cents, reason, actor_id, actor_role, transfer_reversal_id, status)
  values(p_order, p_stripe_refund_id, p_amount, btrim(p_reason), p_actor, p_actor_role, p_transfer_reversal_id, 'succeeded');
  return public.order_transition(p_order, 'refunded', p_actor, p_actor_role, jsonb_build_object('amount_cents', p_amount), null, null);
end
$$;

create or replace function public.order_record_chargeback(p_order uuid, p_stripe_dispute_id text, p_event_id text)
returns public.order_disputes
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.order_record_chargeback(p_order, p_stripe_dispute_id, p_event_id, null);
end
$$;

create or replace function public.order_record_chargeback(
  p_order uuid, p_stripe_dispute_id text, p_event_id text, p_amount_cents int
)
returns public.order_disputes
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders%rowtype;
  d public.order_disputes%rowtype;
  superseded public.order_disputes%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into d from public.order_disputes where stripe_dispute_id = p_stripe_dispute_id;
  if found then return d; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select * into superseded from public.order_disputes where order_id = p_order and status = 'open' and kind <> 'chargeback' for update;
  if found then
    update public.order_disputes set status = 'withdrawn', resolution_note = 'Superseded by a card chargeback', resolved_at = now() where id = superseded.id returning * into superseded;
    insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, before, after, stripe_event_id)
    values('stripe', 'dispute', superseded.id, 'dispute_superseded_by_chargeback', to_jsonb(superseded) || jsonb_build_object('status', 'open', 'resolution_note', null, 'resolved_at', null), to_jsonb(superseded), p_event_id);
  end if;
  if p_amount_cents is not null and (p_amount_cents < 1 or p_amount_cents > o.total_cents - o.refunded_cents) then raise exception 'invalid chargeback amount' using errcode = '22023'; end if;
  insert into public.order_disputes(order_id, kind, stripe_dispute_id, amount_cents, reason_text)
  values(p_order, 'chargeback', p_stripe_dispute_id, p_amount_cents, 'Stripe chargeback') returning * into d;
  if o.status in ('paid', 'shipped', 'delivered', 'completed') then
    perform public.order_transition(p_order, 'disputed', null, 'stripe', jsonb_build_object('reason', 'Stripe chargeback'), null, p_event_id);
  end if;
  return d;
end
$$;

create or replace function public.order_close_chargeback(p_stripe_dispute_id text, p_won boolean, p_event_id text)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  d public.order_disputes%rowtype;
  o public.orders%rowtype;
  amount int;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into d from public.order_disputes where stripe_dispute_id = p_stripe_dispute_id for update;
  if not found then raise exception 'dispute not found' using errcode = 'P0002'; end if;
  select * into o from public.orders where id = d.order_id for update;
  if d.status <> 'open' then return o; end if;
  update public.order_disputes set status = case when p_won then 'resolved_seller' else 'resolved_buyer' end,
    resolution_note = case when p_won then 'Stripe closed chargeback in seller favor' else 'Stripe closed chargeback in buyer favor' end,
    resolved_at = now() where id = d.id;
  if p_won then
    if o.status = 'disputed' then o := public.order_transition(o.id, 'completed', null, 'stripe', '{}', null, p_event_id); end if;
  else
    amount := least(coalesce(d.amount_cents, o.total_cents - o.refunded_cents), o.total_cents - o.refunded_cents);
    if amount > 0 then
      insert into public.order_refunds(order_id, amount_cents, reason, actor_role, status)
      values(o.id, amount, 'Stripe chargeback lost', 'stripe', 'succeeded');
      o := public.order_transition(o.id, 'refunded', null, 'stripe', jsonb_build_object('amount_cents', amount), null, p_event_id);
    end if;
    perform public.mkt_apply_dispute_standing(o.seller_id);
  end if;
  insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, stripe_event_id)
  values('stripe', 'dispute', d.id, case when p_won then 'chargeback_won' else 'chargeback_lost' end, p_event_id);
  return o;
end
$$;

create or replace function public.order_open_dispute(p_order uuid, p_buyer uuid, p_kind text, p_reason text)
returns public.order_disputes
language plpgsql
security definer
set search_path = public
as $$
declare o public.orders%rowtype; d public.order_disputes%rowtype;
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
  elsif o.status not in ('shipped', 'delivered') then raise exception 'dispute window closed' using errcode = '55000'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 10 and 2000 then raise exception 'reason must be 10 to 2000 characters' using errcode = '22023'; end if;
  insert into public.order_disputes(order_id, kind, opened_by, reason_text) values(p_order, p_kind, p_buyer, btrim(p_reason)) returning * into d;
  perform public.order_transition(p_order, 'disputed', p_buyer, 'buyer', jsonb_build_object('reason', btrim(p_reason)));
  if p_kind = 'not_as_described' then insert into public.order_returns(order_id, dispute_id) values(p_order, d.id); end if;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_buyer, 'buyer', 'dispute', d.id, 'dispute_opened', to_jsonb(d));
  return d;
end
$$;

drop function if exists public.order_authorize_return(uuid, uuid, text, jsonb);
create or replace function public.order_authorize_return(
  p_order uuid, p_seller uuid, p_label_path text, p_carrier text, p_tracking_number text
)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare o public.orders%rowtype; d public.order_disputes%rowtype; r public.order_returns%rowtype; trimmed_path text; trimmed_tracking text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  select * into d from public.order_disputes where order_id = p_order and status = 'open' and kind = 'not_as_described' for update;
  if not found then raise exception 'open condition dispute not found' using errcode = 'P0002'; end if;
  if p_seller is distinct from o.seller_id then raise exception 'seller required' using errcode = '42501'; end if;
  trimmed_path := btrim(coalesce(p_label_path, ''));
  trimmed_tracking := btrim(coalesce(p_tracking_number, ''));
  if trimmed_path = '' or trimmed_path not like p_order::text || '/%' then raise exception 'valid return label required' using errcode = '22023'; end if;
  if p_carrier not in ('usps','ups','fedex','dhl','other') or char_length(trimmed_tracking) not between 8 and 40 or trimmed_tracking !~ '^[A-Za-z0-9 -]+$' then raise exception 'valid return tracking is required' using errcode = '22023'; end if;
  select * into r from public.order_returns where dispute_id = d.id for update;
  if not found or r.status <> 'return_requested' then raise exception 'return is not awaiting authorization' using errcode = '55000'; end if;
  update public.order_returns set status = 'return_authorized', label_path = trimmed_path, carrier = p_carrier, tracking_number = trimmed_tracking, return_deadline_at = now() + interval '7 days', authorized_at = now(), updated_at = now() where id = r.id returning * into r;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_seller, 'seller', 'dispute', d.id, 'return_authorized', to_jsonb(r));
  return r;
end
$$;

drop function if exists public.order_ship_return(uuid, uuid, text, text, int);
create or replace function public.order_ship_return(
  p_order uuid, p_buyer uuid
)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare o public.orders%rowtype; r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found or o.buyer_id is distinct from p_buyer then raise exception 'buyer required' using errcode = '42501'; end if;
  select * into r from public.order_returns where order_id = p_order and status = 'return_authorized' for update;
  if not found then raise exception 'return is not authorized' using errcode = '55000'; end if;
  if r.return_deadline_at < now() then raise exception 'return deadline passed' using errcode = '55000'; end if;
  update public.order_returns set status = 'return_shipped', shipped_at = now(), updated_at = now() where id = r.id returning * into r;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_buyer, 'buyer', 'order', p_order, 'return_shipped', to_jsonb(r));
  return r;
end
$$;

create or replace function public.order_receive_return(p_order uuid, p_seller uuid)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare o public.orders%rowtype; r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found or o.seller_id is distinct from p_seller then raise exception 'seller required' using errcode = '42501'; end if;
  select * into r from public.order_returns where order_id = p_order and status in ('return_shipped','returned') order by created_at desc limit 1 for update;
  if not found then raise exception 'return is not shipped' using errcode = '55000'; end if;
  if r.status = 'return_shipped' then update public.order_returns set status = 'returned', received_at = now(), updated_at = now() where id = r.id returning * into r; end if;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_seller, 'seller', 'order', p_order, 'return_received', to_jsonb(r));
  return r;
end
$$;

create or replace function public.order_mark_return_exception(p_order uuid, p_admin uuid, p_reason text)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_reason,''))) < 3 then raise exception 'return exception reason required' using errcode = '22023'; end if;
  select * into r from public.order_returns where order_id = p_order and status not in ('refunded','return_exception') order by created_at desc limit 1 for update;
  if not found then raise exception 'return not found' using errcode = 'P0002'; end if;
  update public.order_returns set status = 'return_exception', exception_reason = btrim(p_reason), updated_at = now() where id = r.id returning * into r;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_admin, 'admin', 'order', p_order, 'return_exception', to_jsonb(r));
  return r;
end
$$;

create or replace function public.order_mark_return_overdue(p_return uuid)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  update public.order_returns set admin_escalated_at = now(), updated_at = now() where id = p_return and status = 'return_shipped' and shipped_at <= now() - interval '10 days' and admin_escalated_at is null returning * into r;
  if r.id is not null then insert into public.marketplace_audit_log(actor_role, entity, entity_id, action, after) values('system', 'order', r.order_id, 'return_overdue_escalated', to_jsonb(r)); end if;
  return r;
end
$$;

create or replace function public.order_resolve_dispute(
  p_admin uuid, p_order uuid, p_outcome text, p_note text,
  p_refund_cents int default null, p_stripe_refund_id text default null
)
returns public.order_disputes
language plpgsql
security definer
set search_path = public
as $$
declare d public.order_disputes%rowtype; o public.orders%rowtype; prior_status text; r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if p_outcome not in ('buyer','seller','withdrawn') or char_length(btrim(coalesce(p_note,''))) < 3 then raise exception 'valid outcome and note required' using errcode = '22023'; end if;
  select * into d from public.order_disputes where order_id = p_order and status = 'open' for update;
  if not found then raise exception 'open dispute not found' using errcode = 'P0002'; end if;
  select * into o from public.orders where id = p_order for update;
  if p_outcome = 'buyer' then
    if p_stripe_refund_id is null then raise exception 'buyer outcome requires a Stripe refund id' using errcode = '22023'; end if;
    if not exists (select 1 from public.order_refunds r2 where r2.order_id = p_order and r2.stripe_refund_id = p_stripe_refund_id) then
      if p_refund_cents is null or p_refund_cents < 1 or p_refund_cents > o.total_cents - o.refunded_cents then raise exception 'valid refund amount required' using errcode = '22023'; end if;
      o := public.order_record_refund(p_order, p_refund_cents, p_note, p_admin, 'admin', p_stripe_refund_id, null);
    end if;
  elsif p_outcome = 'seller' then
    o := public.order_transition(p_order, 'completed', p_admin, 'admin', '{}');
    select * into r from public.order_returns where dispute_id = d.id for update;
    if r.id is not null and r.status not in ('refunded','return_exception') then update public.order_returns set status = 'return_exception', exception_reason = btrim(p_note), updated_at = now() where id = r.id; end if;
  else
    if d.kind = 'chargeback' then raise exception 'chargeback cannot be withdrawn' using errcode = '22023'; end if;
    select substring(a.action from '^transition:(.+)->disputed$') into prior_status from public.marketplace_audit_log a where a.entity = 'order' and a.entity_id = p_order and a.action like 'transition:%->disputed' order by a.id desc limit 1;
    if prior_status not in ('shipped','delivered') then raise exception 'prior status unavailable' using errcode = '55000'; end if;
    update public.orders set status = prior_status where id = p_order returning * into o;
    select * into r from public.order_returns where dispute_id = d.id for update;
    if r.id is not null and r.status not in ('refunded','return_exception') then update public.order_returns set status = 'return_exception', exception_reason = 'Dispute withdrawn', updated_at = now() where id = r.id; end if;
  end if;
  update public.order_disputes set status = case p_outcome when 'buyer' then 'resolved_buyer' when 'seller' then 'resolved_seller' else 'withdrawn' end, resolution_note = btrim(p_note), resolved_at = now(), resolved_by = p_admin where id = d.id returning * into d;
  if p_outcome = 'buyer' then
    update public.order_returns set status = 'refunded', refunded_at = now(), updated_at = now() where dispute_id = d.id and status in ('returned','return_exception');
    perform public.mkt_apply_dispute_standing(o.seller_id);
  end if;
  insert into public.marketplace_audit_log(actor_id, actor_role, entity, entity_id, action, after) values(p_admin, 'admin', 'dispute', d.id, 'dispute_resolved_' || p_outcome, to_jsonb(d));
  return d;
end
$$;

create or replace function public.mkt_close_expired_return(p_return uuid)
returns public.order_returns
language plpgsql
security definer
set search_path = public
as $$
declare r public.order_returns%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  select * into r from public.order_returns where id = p_return for update;
  if not found or r.status <> 'return_authorized' or r.return_deadline_at > now() then return r; end if;
  perform public.order_resolve_dispute(null, r.order_id, 'seller', 'Buyer missed the 7-day return deadline', null, null);
  select * into r from public.order_returns where id = p_return;
  return r;
end
$$;

revoke all on function public.mkt_order_seller_owed(uuid) from public, anon, authenticated;
revoke all on function public.mkt_order_payout_due(uuid) from public, anon, authenticated;
revoke all on function public.mkt_transfer_reversal_due(uuid) from public, anon, authenticated;
revoke all on function public.mkt_payout_due(int) from public, anon, authenticated;
revoke all on function public.mkt_prepare_transfer_reversal(uuid,text,text) from public, anon, authenticated;
revoke all on function public.mkt_complete_transfer_reversal(uuid,text) from public, anon, authenticated;
revoke all on function public.mkt_fail_transfer_reversal(uuid,text) from public, anon, authenticated;
revoke all on function public.order_record_refund(uuid,int,text,uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.order_record_chargeback(uuid,text,text) from public, anon, authenticated;
revoke all on function public.order_record_chargeback(uuid,text,text,int) from public, anon, authenticated;
revoke all on function public.order_close_chargeback(text,boolean,text) from public, anon, authenticated;
revoke all on function public.order_open_dispute(uuid,uuid,text,text) from public, anon, authenticated;
revoke all on function public.order_authorize_return(uuid,uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.order_ship_return(uuid,uuid) from public, anon, authenticated;
revoke all on function public.order_receive_return(uuid,uuid) from public, anon, authenticated;
revoke all on function public.order_mark_return_exception(uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.order_mark_return_overdue(uuid) from public, anon, authenticated;
revoke all on function public.order_resolve_dispute(uuid,uuid,text,text,int,text) from public, anon, authenticated;
revoke all on function public.mkt_close_expired_return(uuid) from public, anon, authenticated;

grant execute on function public.mkt_order_seller_owed(uuid), public.mkt_order_payout_due(uuid), public.mkt_transfer_reversal_due(uuid), public.mkt_payout_due(int) to service_role;
grant execute on function public.mkt_prepare_transfer_reversal(uuid,text,text), public.mkt_complete_transfer_reversal(uuid,text), public.mkt_fail_transfer_reversal(uuid,text) to service_role;
grant execute on function public.order_record_refund(uuid,int,text,uuid,text,text,text) to service_role;
grant execute on function public.order_record_chargeback(uuid,text,text), public.order_record_chargeback(uuid,text,text,int), public.order_close_chargeback(text,boolean,text) to service_role;
grant execute on function public.order_open_dispute(uuid,uuid,text,text), public.order_authorize_return(uuid,uuid,text,text,text), public.order_ship_return(uuid,uuid), public.order_receive_return(uuid,uuid), public.order_mark_return_exception(uuid,uuid,text), public.order_mark_return_overdue(uuid), public.order_resolve_dispute(uuid,uuid,text,text,int,text), public.mkt_close_expired_return(uuid) to service_role;

commit;

-- Rollback:
-- Re-run the immediately preceding definitions of mkt_order_payout_due,
-- mkt_payout_due, order_record_refund, order_record_chargeback,
-- order_close_chargeback, order_open_dispute, and order_resolve_dispute.
-- The new functions and tables are dropped by rollback if required. No live
-- rows are deleted; additive columns remain in place.
