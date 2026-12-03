-- This workspace has its own provider key and limits. Keep ordinary chat's ledger and limits separate.
create table if not exists hosted_hunt_spend (
  id uuid primary key,
  provider text not null check (provider in ('claude', 'apify')),
  purpose text not null check (purpose in ('photo', 'santa')),
  started_at timestamptz not null,
  cycle_start timestamptz not null,
  usd numeric not null check (usd >= 0),
  settled_at timestamptz
);
create index if not exists hosted_hunt_provider_cycle on hosted_hunt_spend(provider, cycle_start, started_at);

create or replace function reserve_hosted_hunt(
  p_id uuid, p_provider text, p_purpose text, p_at timestamptz, p_day_start timestamptz,
  p_cycle_start timestamptz, p_provider_usage numeric, p_max numeric, p_day_cap numeric, p_cycle_cap numeric,
  p_user uuid, p_request text, p_token uuid
) returns boolean language plpgsql as $$
declare daily numeric; cycle numeric;
begin
  -- Match ordinary inference's account-before-spend lock order.
  if p_user is not null then
    perform user_id from entitlements where user_id = p_user for update;
  end if;
  perform id from spend_mutex where id = 1 for update;
  select coalesce(sum(usd) filter (where started_at >= p_day_start), 0), coalesce(sum(usd), 0)
    into daily, cycle from hosted_hunt_spend where provider = p_provider and cycle_start = p_cycle_start;
  if p_max <= 0 or p_provider_usage < 0 or daily + p_max > p_day_cap or cycle + p_provider_usage + p_max > p_cycle_cap then
    return false;
  end if;
  if p_user is not null then
    update entitlement_hunts set started_at = coalesce(started_at, clock_timestamp())
      where user_id = p_user and request_id = p_request and (admission_token = p_token or admission_token is null)
        and (started_at is not null or pending_until > clock_timestamp());
    if not found then return false; end if;
  end if;
  insert into hosted_hunt_spend(id, provider, purpose, started_at, cycle_start, usd)
    values (p_id, p_provider, p_purpose, p_at, p_cycle_start, p_max);
  return true;
end $$;
