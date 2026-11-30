create table native_purchase_recovery (
  platform text not null,
  external_key text not null,
  claim_id uuid not null,
  check_after timestamptz not null,
  primary key (platform, external_key),
  foreign key (platform, external_key) references entitlement_purchases(platform, external_key) on delete cascade
);

create index entitlement_purchases_recovery_due on entitlement_purchases(platform, expires_at, external_key)
  where upsell_paid and state in ('active', 'grace') and not cancel_at_period_end;

-- An observation is usable only while this worker owns its claim and the
-- purchase still matches the row seen before the outbound store request.
-- Acquire the account lock first, consistent with entitlement_apply_event.
create function native_purchase_recovery_apply(
  p_user uuid, p_platform text, p_key text, p_claim uuid,
  p_prior_state text, p_prior_expiry timestamptz, p_prior_event timestamptz,
  p_original text, p_product text, p_state text, p_expiry timestamptz,
  p_event_at timestamptz, p_cancel boolean, p_event text
) returns boolean language plpgsql as $$
declare
  purchase entitlement_purchases%rowtype;
begin
  perform 1 from entitlements where user_id = p_user for update;
  if not found then return false; end if;
  select * into purchase from entitlement_purchases where platform = p_platform and external_key = p_key for update;
  if not found or purchase.user_id <> p_user or purchase.original_transaction_id <> p_original
     or purchase.product <> p_product or not purchase.upsell_paid or purchase.cancel_at_period_end
     or purchase.state not in ('active', 'grace') or purchase.state <> p_prior_state
     or purchase.expires_at <> p_prior_expiry or purchase.event_at <> p_prior_event then
    return false;
  end if;
  if not exists (
    select 1 from native_purchase_recovery
    where platform = p_platform and external_key = p_key and claim_id = p_claim and check_after > clock_timestamp()
  ) or p_event_at < purchase.event_at or p_event_at > clock_timestamp() + interval '5 minutes' then
    return false;
  end if;
  if p_state in ('active', 'grace') then
    if p_expiry <= clock_timestamp() or p_expiry < purchase.expires_at
       or (p_expiry = purchase.expires_at and p_state = purchase.state and not p_cancel) then
      return false;
    end if;
  elsif p_state not in ('expired', 'revoked') then
    return false;
  end if;
  return entitlement_apply_event(
    p_user, p_platform, p_key, p_event, p_original, p_product, p_state, p_expiry, p_event_at, p_cancel, null, null
  );
end;
$$;
