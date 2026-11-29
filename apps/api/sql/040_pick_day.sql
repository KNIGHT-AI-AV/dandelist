-- Keep legacy admissions charged; HTTP picks bind the validated client calendar day.
alter table entitlement_hunts add column pick_day date;
create index entitlement_hunts_pick_day on entitlement_hunts(user_id,pick_day) where kind='pick';
create function entitlement_admit(p_user uuid,p_kind text,p_request text,p_fingerprint text,p_token uuid,p_day date) returns text language plpgsql as $$
declare a jsonb; previous record; tier text; used integer;
begin
  if p_kind<>'pick' or p_day is null or abs(p_day-(clock_timestamp() at time zone 'UTC')::date)>1 then raise exception 'Invalid pick day'; end if;
  a:=entitlement_allowance(p_user); -- locks the account across all devices and reclaims unstarted leases
  select kind,fingerprint into previous from entitlement_hunts where user_id=p_user and request_id=p_request
    union all select kind,fingerprint from entitlement_cached_requests where user_id=p_user and request_id=p_request limit 1;
  if found then
    if previous.kind=p_kind and previous.fingerprint=p_fingerprint then return 'duplicate'; end if;
    return 'conflict';
  end if;
  tier:=a->>'tier';
  if tier='free' then used:=(a->'allowances'->'pick'->>'used')::integer;
  else
    select count(*) into used from entitlement_hunts where user_id=p_user and kind='pick'
      and coalesce(pick_day,(admitted_at at time zone 'UTC')::date)=p_day;
  end if;
  if a->>'source' is null and used>=entitlement_cap(tier,'pick') then
    return case when tier='free' then 'allowance_free' else 'allowance_member' end;
  end if;
  insert into entitlement_hunts(user_id,kind,request_id,fingerprint,period_key,admission_token,started_at,pending_until,pick_day)
    values(p_user,p_kind,p_request,p_fingerprint,entitlement_period(tier,p_kind,clock_timestamp()),p_token,
      case when p_token is null then clock_timestamp() end,
      case when p_token is not null then clock_timestamp()+interval '10 minutes' end,p_day);
  return 'admitted';
end $$;
create or replace function entitlement_allowance(p_user uuid) returns jsonb language plpgsql as $$
declare tier text; e entitlements%rowtype; k text; period text; used integer; cap integer; reset_at timestamptz;
  at timestamptz; allowances jsonb:='{}'; source text;
begin
  tier:=entitlement_tier(p_user); -- refresh holds the account row lock for the entire statement
  at:=clock_timestamp();
  -- A crashed request cannot strand a unit: reads/admission reclaim leases after at most ten minutes.
  delete from entitlement_hunts where user_id=p_user and started_at is null and pending_until<=at;
  select * into e from entitlements where user_id=p_user;
  source:=entitlement_staff_source(p_user);
  foreach k in array array['hunt','concierge','pick','retake'] loop
    period:=entitlement_period(tier,k,at); cap:=entitlement_cap(tier,k);
    select count(*) into used from entitlement_hunts h where h.user_id=p_user and h.kind=k
      and (h.period_key=period or (tier='trial' and k='hunt' and h.period_key='trial'))
      and (k<>'pick' or tier='free' or coalesce(h.pick_day,(h.admitted_at at time zone 'UTC')::date)=(at at time zone 'UTC')::date);
    reset_at:=case when k='pick' and tier<>'free' then (date_trunc('day',at at time zone 'UTC')+interval '1 day') at time zone 'UTC'
      when tier='trial' then least(e.expires_at,e.trial_ends_at,e.trial_started_at+interval '14 days')
      when k='pick' then (date_trunc('week',at at time zone 'UTC')+interval '1 week') at time zone 'UTC'
      else (date_trunc('month',at at time zone 'UTC')+interval '1 month') at time zone 'UTC' end;
    if tier='trial' then reset_at:=least(reset_at,e.expires_at,e.trial_ends_at,e.trial_started_at+interval '14 days'); end if;
    allowances:=allowances || jsonb_build_object(k,jsonb_build_object('used',used,'left',case when source is null then greatest(0,cap-used) end,
      'cap',case when source is null then cap end,'resetAt',reset_at));
  end loop;
  return jsonb_build_object('tier',tier,'state',e.state,'source',source,'allowances',allowances,
    'trialEligible',e.trial_started_at is null and not exists(select 1 from entitlement_purchases where user_id=p_user));
end $$;
