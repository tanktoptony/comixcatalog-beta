-- 0122_founder_fee_rate.sql
--
-- Standard marketplace fee: 8% of each Buy now order (item price plus
-- shipping). Founding Collectors pay 5% for life. Tony 2026-11-29.
--
-- The seller determines the rate when an order is created. The order stores
-- the resulting platform fee and seller net, so existing orders keep the fee
-- they were created with. Card processing remains 2.9% + 30 cents and is paid
-- by the seller.
--
-- Keep FEE_CONFIG in src/lib/orders.js equal to mkt_fee_config()
-- (src/lib/orders.test.js checks it).
--
-- Applied in production 2026-11-29.
--
-- Rollback:
--   rerun the mkt_fee_config() definition from 0108_beta_platform_fee.sql;
--   rerun the order_create_multi(uuid,uuid[],text) definition from
--   0120_checkout_needs_shipping.sql; and restore FEE_CONFIG in src/lib/orders.js.

create or replace function public.mkt_fee_config() returns jsonb language sql immutable security definer set search_path=public as $$
 select '{"platform_fee_bps":800,"founder_platform_fee_bps":500,"processing_fee_bps":290,"processing_fee_fixed_cents":30,"reservation_minutes":35,"auto_deliver_days":14,"complete_after_delivery_days":3,"tracking_required_cents":5000,"ship_to_retention_days":120}'::jsonb
$$;
-- migration-check: allow UPDATE listings appears only inside the recreated order function, reserving copies by id rather than performing a bulk update.

create or replace function public.order_create_multi(p_buyer uuid,p_listings uuid[],p_request_id text)
returns public.orders language plpgsql security definer set search_path=public as $$
declare
  ids uuid[]; n int; seller uuid; extra int; item_total int; shipping int; total int;
  platform_fee int; processing_fee int; seller_net int; expiry timestamptz;
  cfg jsonb:=public.mkt_fee_config(); block_code text; first_l public.listings%rowtype;
  result public.orders%rowtype; r record; photos jsonb;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise exception 'service role required' using errcode='42501'; end if;
  select array_agg(distinct x order by x) into ids from unnest(p_listings) x;
  n:=coalesce(array_length(ids,1),0);
  if p_buyer is null or n not between 1 and 20 or n<>coalesce(array_length(p_listings,1),0) then
    raise exception '1 to 20 unique listings are required' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('mkt_buyer:'||p_buyer::text));
  -- Deterministic row locks make overlapping carts serialize without deadlocks.
  perform 1 from public.listings where id=any(ids) order by id for update;
  if (select count(*) from public.listings where id=any(ids))<>n then raise exception 'listing not found' using errcode='P0002'; end if;

  -- Lazily release expired reservations before validating the whole cart.
  for r in select distinct oi.order_id from public.order_items oi join public.orders o on o.id=oi.order_id
    where oi.listing_id=any(ids) and o.status in ('created','awaiting_payment') and o.checkout_expires_at<now()
  loop perform public.order_transition(r.order_id,'cancelled',null,'system','{}',p_request_id,null); end loop;

  if exists(select 1 from public.listings where id=any(ids) and (status<>'active' or price_cents is null)) then
    raise exception 'listing is unavailable' using errcode='55006';
  end if;
  select seller_id into seller from public.listings where id=ids[1];
  if exists(select 1 from public.listings where id=any(ids) and seller_id<>seller) then raise exception 'listings must have one seller' using errcode='22023'; end if;
  if seller=p_buyer then raise exception 'buyer cannot be seller' using errcode='22023'; end if;
  if not exists(select 1 from public.profiles p where p.id=seller and p.username is not null and p.is_public is not false and p.show_for_sale is not false)
    then raise exception 'seller profile is not visible' using errcode='55006'; end if;
  if not exists(select 1 from public.profiles where id=p_buyer) then raise exception 'buyer profile required' using errcode='42501'; end if;
  if exists(select 1 from public.user_blocks where (blocker_id=p_buyer and blocked_id=seller) or (blocker_id=seller and blocked_id=p_buyer))
    then raise exception 'buyer and seller cannot trade' using errcode='42501'; end if;
  for r in select id from public.listings where id=any(ids) loop
    block_code:=public.mkt_listing_checkout_block(r.id);
    if block_code is not null then raise exception 'listing not eligible: %',block_code using errcode='55006'; end if;
  end loop;
  -- Every copy must still exist: the paid step marks each one sold, and a
  -- missing copy there would strand an order the buyer already paid for.
  if exists(select 1 from public.listings l where l.id=any(ids)
    and not exists(select 1 from public.user_collections uc where uc.id=l.collection_id)) then
    raise exception 'collection item not found' using errcode='P0002';
  end if;
  select coalesce(additional_item_shipping_cents,100) into extra from public.seller_accounts where user_id=seller;
  extra:=coalesce(extra,100);
  select sum(price_cents),max(coalesce(shipping_cents,0)) into item_total,shipping from public.listings where id=any(ids);
  shipping:=shipping+extra*(n-1); total:=item_total+shipping;
  -- mkt_listing_checkout_block checks a new seller's open-order cap one copy
  -- at a time; check the whole order against it too.
  if exists(select 1 from public.seller_accounts where user_id=seller and tier='new')
    and (select coalesce(sum(total_cents),0) from public.orders where seller_id=seller and status in ('created','awaiting_payment','paid'))
      + total > (public.mkt_seller_config()->>'new_seller_max_open_cents')::int then
    raise exception 'listing not eligible: new_seller_open_order_cap' using errcode='55006';
  end if;
  block_code:=public.mkt_buyer_order_block(p_buyer,total);
  if block_code is not null then raise exception 'buyer limit: %',block_code using errcode='54000'; end if;
  platform_fee:=round(total*(case when exists(select 1 from public.profiles where id=seller and is_founding_collector is true) then (cfg->>'founder_platform_fee_bps')::numeric else (cfg->>'platform_fee_bps')::numeric end)/10000)::int;
  processing_fee:=round(total*(cfg->>'processing_fee_bps')::numeric/10000)::int+(cfg->>'processing_fee_fixed_cents')::int;
  seller_net:=total-platform_fee-processing_fee;
  if seller_net<0 then raise exception 'seller net cannot be negative' using errcode='22023'; end if;
  expiry:=now()+make_interval(mins=>(cfg->>'reservation_minutes')::int);
  select * into first_l from public.listings where id=ids[1];
  select coalesce(jsonb_agg(jsonb_build_object('storage_path',storage_path,'thumb_path',thumb_path,'kind',kind,'sort_order',sort_order,'width',width,'height',height,'bytes',bytes) order by sort_order,created_at),'[]')
    into photos from public.listing_photos where collection_id=first_l.collection_id and owner_id=seller;
  update public.listings set status='reserved',reserved_until=expiry,updated_at=now() where id=any(ids);
  insert into public.orders(listing_id,buyer_id,seller_id,series_title,issue_number,release_year,publisher,variant_label,gcd_issue_id,cover_path,condition,grade_numeric,slab_company,slab_cert_number,restored,signed,condition_notes,photo_keys,item_cents,shipping_cents,tax_cents,total_cents,platform_fee_cents,processing_fee_cents,seller_net_cents,checkout_expires_at,livemode)
  select first_l.id,p_buyer,seller,first_l.series_title,first_l.issue_number,first_l.release_year,first_l.publisher,uc.variant_label,first_l.gcd_issue_id,first_l.cover_path,first_l.condition,first_l.grade_numeric,first_l.slab_company,first_l.slab_cert_number,first_l.restored,first_l.signed,first_l.condition_notes,photos,item_total,shipping,0,total,platform_fee,processing_fee,seller_net,expiry,public.mkt_checkout_livemode()
  from public.user_collections uc where uc.id=first_l.collection_id returning * into result;
  insert into public.order_items(order_id,listing_id,collection_id,gcd_issue_id,series_title,issue_number,cover_path,condition,grade_numeric,slab_company,item_cents)
  select result.id,l.id,l.collection_id,l.gcd_issue_id,l.series_title,l.issue_number,l.cover_path,l.condition,l.grade_numeric,l.slab_company,l.price_cents
  from public.listings l where l.id=any(ids);
  insert into public.marketplace_audit_log(actor_id,actor_role,entity,entity_id,action,after,request_id)
    values(p_buyer,'buyer','order',result.id,'created',to_jsonb(result)-'ship_to',p_request_id);
  return result;
end $$;

revoke all on function public.order_create_multi(uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.order_create_multi(uuid,uuid[],text) to service_role;
