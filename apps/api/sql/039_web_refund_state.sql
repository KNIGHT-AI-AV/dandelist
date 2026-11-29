-- A routine subscription update cannot restore a fully refunded membership period.
alter table entitlement_purchases add column web_refunded_until timestamptz;
create function billing_apply_stripe_event(p_user uuid,p_key text,p_event text,p_product text,p_state text,
  p_expires timestamptz,p_event_at timestamptz,p_cancel boolean) returns boolean language plpgsql as $$
declare previous entitlement_purchases%rowtype; result boolean; effective_state text:=p_state;
begin
  -- Reuse MG-0177's account lock and existing event ordering/dedupe in the same transaction.
  perform entitlement_refresh(p_user);
  select * into previous from entitlement_purchases where platform='web' and external_key=p_key;
  if p_state in ('active','grace') and previous.web_refunded_until>=p_expires then effective_state:='revoked'; end if;
  result:=entitlement_apply_event(p_user,'web',p_key,p_event,p_key,p_product,effective_state,p_expires,p_event_at,p_cancel,null,null,null);
  if result and p_state='revoked' then
    update entitlement_purchases set web_refunded_until=greatest(web_refunded_until,p_expires)
      where platform='web' and external_key=p_key and user_id=p_user and event_at=p_event_at and state='revoked';
  end if;
  return result;
end $$;
