-- Additive and account-scoped. No device IDs, content, audience segments or marketing channels.
create table membership_upsell_events (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  surface text check(surface ~ '^S([1-9]|1[0-7])$'),
  action text not null check(action in ('shown','dismissed','converted','opened','app_open')),
  at timestamptz not null,
  cycle text,
  check((action='app_open' and surface is null) or (action<>'app_open' and surface is not null))
);
create index membership_upsell_events_account on membership_upsell_events(user_id,id);
create index membership_upsell_events_time on membership_upsell_events(user_id,at);

-- Bound requests as well as accepted events, including retries, invalid actions and duplicate opens.
create table membership_upsell_requests (
  user_id uuid primary key references users(id) on delete cascade,
  bucket timestamptz not null,
  requests integer not null check(requests between 1 and 120)
);
create function membership_take_upsell_request(p_user uuid,p_at timestamptz) returns boolean language plpgsql as $$
declare allowed boolean;
begin
  insert into membership_upsell_requests(user_id,bucket,requests)values(p_user,date_trunc('minute',p_at),1)
    on conflict(user_id)do update set bucket=excluded.bucket,
      requests=case when membership_upsell_requests.bucket=excluded.bucket then membership_upsell_requests.requests+1 else 1 end
    where membership_upsell_requests.bucket<>excluded.bucket or membership_upsell_requests.requests<120
    returning true into allowed;
  return coalesce(allowed,false);
end $$;

-- Verified period extensions only; notification replay and grace recovery are not renewals.
alter table entitlement_purchases add column upsell_renewals integer not null default 0 check(upsell_renewals between 0 and 2);
alter table entitlement_purchases add column upsell_paid boolean not null default false;
create function membership_count_renewal() returns trigger language plpgsql as $$
begin
  if tg_op='INSERT' then
    new.upsell_paid:=new.state in ('active','grace');
    new.upsell_renewals:=0;
    return new;
  end if;
  new.upsell_paid:=old.upsell_paid or old.state in ('active','grace') or new.state in ('active','grace');
  new.upsell_renewals:=case when new.product<>old.product then 0
    when new.product='com.knightaiav.dandelist.premium.monthly' and new.state='active' and old.state in ('active','grace')
      and new.expires_at>old.expires_at and new.event_at>old.event_at then least(2,old.upsell_renewals+1)
    else old.upsell_renewals end;
  return new;
end $$;
create trigger membership_count_renewal before insert or update on entitlement_purchases for each row execute function membership_count_renewal();

-- Compare-and-insert: the snapshot that authorized a display must still be current under the account lock.
create function membership_record_upsell(p_user uuid,p_surface text,p_action text,p_at timestamptz,p_cycle text,p_revision bigint,p_tier text)
returns text language plpgsql as $$
declare revision bigint; n integer;
begin
  perform 1 from users where id=p_user and ai_consent_version=2 for no key update;
  if not found then return 'unavailable'; end if;
  if entitlement_tier(p_user)<>p_tier then return 'stale'; end if;
  select coalesce(max(id),0),count(*) into revision,n from membership_upsell_events where user_id=p_user;
  if revision<>p_revision then return 'stale'; end if;
  if n>=10000 or (select count(*) from membership_upsell_events where user_id=p_user and at>p_at-interval '1 hour')>=120
    or (select count(*) from membership_upsell_events where user_id=p_user and at>p_at-interval '1 day')>=1000 then return 'rate_limited'; end if;
  insert into membership_upsell_events(user_id,surface,action,at,cycle)values(p_user,p_surface,p_action,p_at,p_cycle);
  return 'recorded';
end $$;
