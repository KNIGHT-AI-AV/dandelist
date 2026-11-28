-- Additive: the legacy three-argument hunt admission remains available for old code.
alter table entitlement_hunts add column kind text not null default 'hunt'
  check(kind in ('hunt','concierge','pick','retake'));
create index entitlement_hunts_kind_period on entitlement_hunts(user_id,kind,period_key);
-- Legacy admissions remain charged. New HTTP admissions are leased until the first spend reservation.
alter table entitlement_hunts add column started_at timestamptz default clock_timestamp();
alter table entitlement_hunts add column admission_token uuid;
alter table entitlement_hunts add column pending_until timestamptz;
alter table entitlement_hunts add constraint entitlement_pending_lease check
  (started_at is not null or (admission_token is not null and pending_until is not null));
-- Release never refreshes or rewrites entitlement/purchase/trial/ledger state.
create function entitlement_release(p_user uuid,p_request text,p_token uuid) returns void language plpgsql as $$
begin
  perform user_id from entitlements where user_id=p_user for update;
  delete from entitlement_hunts where user_id=p_user and request_id=p_request
    and admission_token=p_token and started_at is null;
end $$;
-- Cache delivery binds an idempotency key but consumes no allowance unit.
create table entitlement_cached_requests (
  user_id uuid not null references users(id) on delete cascade,
  request_id text not null,
  kind text not null check(kind in ('hunt','concierge','pick','retake')),
  fingerprint text not null,
  primary key(user_id,request_id)
);
-- Privileged server configuration only. Team accounts continue to use users.team.
create table entitlement_staff_sources (
  user_id uuid primary key references users(id) on delete cascade,
  source text not null check(source in ('judge'))
);
create function entitlement_staff_source(p_user uuid) returns text language sql stable as $$
  select case when u.team then 'team' else s.source end from users u
    left join entitlement_staff_sources s on s.user_id=u.id where u.id=p_user
$$;
create function entitlement_tier(p_user uuid) returns text language plpgsql as $$
declare e entitlements%rowtype;
begin
  e:=entitlement_refresh(p_user);
  return case when e.expires_at>clock_timestamp() and e.state='trialing'
      and e.trial_started_at is not null and e.trial_ends_at>clock_timestamp()
      and e.trial_started_at+interval '14 days'>clock_timestamp() then 'trial'
    when e.expires_at>clock_timestamp() and e.state in ('active','grace') then 'member' else 'free' end;
end $$;
-- One definition is used by both admission and the allowance read; mirrored in TypeScript.
create function entitlement_cap(p_tier text,p_kind text) returns integer language sql immutable as $$
  select case p_tier
    when 'free' then case p_kind when 'hunt' then 3 when 'concierge' then 10 when 'pick' then 1 when 'retake' then 0 end
    when 'trial' then case p_kind when 'hunt' then 10 when 'concierge' then 60 when 'pick' then 1 when 'retake' then 5 end
    when 'member' then case p_kind when 'hunt' then 20 when 'concierge' then 200 when 'pick' then 1 when 'retake' then 15 end end
$$;
create function entitlement_period(p_tier text,p_kind text,p_at timestamptz) returns text language sql immutable as $$
  select case when p_tier='free' then 'free:' || to_char(p_at at time zone 'UTC',case when p_kind='pick' then 'IYYY-IW' else 'YYYY-MM' end)
    when p_tier='trial' then 'trial:' || p_kind else to_char(p_at at time zone 'UTC','YYYY-MM') end
$$;
create function entitlement_allowance(p_user uuid) returns jsonb language plpgsql as $$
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
      and (k<>'pick' or tier='free' or h.admitted_at >= date_trunc('day',at at time zone 'UTC') at time zone 'UTC');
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
create function entitlement_admit(p_user uuid,p_kind text,p_request text,p_fingerprint text,p_token uuid default null) returns text language plpgsql as $$
declare a jsonb; previous record; tier text;
begin
  if p_kind not in ('hunt','concierge','pick','retake') or p_kind is null then raise exception 'Invalid admission kind'; end if;
  a:=entitlement_allowance(p_user);
  select kind,fingerprint into previous from entitlement_hunts where user_id=p_user and request_id=p_request
    union all select kind,fingerprint from entitlement_cached_requests where user_id=p_user and request_id=p_request limit 1;
  if found then
    if previous.fingerprint<>p_fingerprint or previous.kind<>p_kind then return 'conflict'; end if;
    return 'duplicate';
  end if;
  tier:=a->>'tier';
  if a->>'source' is null and (a->'allowances'->p_kind->>'left')::integer<=0 then
    return case when tier='free' then 'allowance_free' else 'allowance_member' end;
  end if;
  insert into entitlement_hunts(user_id,kind,request_id,fingerprint,period_key,admission_token,started_at,pending_until)
    values(p_user,p_kind,p_request,p_fingerprint,entitlement_period(tier,p_kind,clock_timestamp()),p_token,
      case when p_token is null then clock_timestamp() end,
      case when p_token is not null then clock_timestamp()+interval '10 minutes' end);
  return 'admitted';
end $$;
create function entitlement_cache(p_user uuid,p_kind text,p_request text,p_fingerprint text) returns text language plpgsql as $$
declare previous record;
begin
  perform entitlement_refresh(p_user); -- same per-account lock as admission, no quota mutation
  select kind,fingerprint into previous from entitlement_hunts where user_id=p_user and request_id=p_request
    union all select kind,fingerprint from entitlement_cached_requests where user_id=p_user and request_id=p_request limit 1;
  if found then
    if previous.fingerprint<>p_fingerprint or previous.kind<>p_kind then return 'conflict'; end if;
    return 'duplicate';
  end if;
  insert into entitlement_cached_requests(user_id,request_id,kind,fingerprint)values(p_user,p_request,p_kind,p_fingerprint);
  return 'cached';
end $$;
