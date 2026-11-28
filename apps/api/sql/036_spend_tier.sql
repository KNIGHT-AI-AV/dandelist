-- Preserve every old row and the existing spend_reserve signature/windows.
alter table spend_reservations add column tier text check(tier in ('free','trial','member','staff'));
alter table spend_ledger add column tier text check(tier in ('free','trial','member','staff'));
create index spend_ledger_tier_created on spend_ledger(tier,created_at);
create function spend_ledger_tier() returns trigger language plpgsql as $$
begin
  if new.reservation_id is not null then
    select tier into new.tier from spend_reservations where id=new.reservation_id;
  end if;
  return new;
end $$;
create trigger spend_ledger_tier before insert on spend_ledger for each row execute function spend_ledger_tier();

create or replace function spend_reserve(p_id uuid, p_pool text, p_user text, p_scope text, p_usd numeric,
  p_mine numeric, p_ttl_ms integer, p_policies jsonb) returns text language plpgsql as $$
declare p jsonb; spent numeric; total numeric; pending numeric; extra numeric; cap numeric; reservation_tier text; admission jsonb;
begin
  select value into admission from jsonb_array_elements(p_policies) where value->>'admissionRequest' is not null limit 1;
  -- Lock order is always account, then spend mutex. Release/admission use this same account lock.
  if admission is not null then
    if p_pool<>'claude' or p_user is null or admission->>'userId'<>p_user then raise exception 'Invalid admission policy'; end if;
    perform user_id from entitlements where user_id=p_user::uuid for update;
  end if;
  perform id from spend_mutex where id = 1 for update;
  if exists (select 1 from spend_reservations where id = p_id) then
    raise exception 'Reservation ID already used';
  end if;
  update spend_reservations set state = 'expired' where state = 'held' and expires_at <= clock_timestamp();
  if p_user is not null and (select count(*) from spend_reservations where pool = p_pool and user_id = p_user and state = 'held') >= 8 then return 'slots'; end if;
  select value->>'tier' into reservation_tier from jsonb_array_elements(p_policies) where value->>'tier' is not null limit 1;
  for p in select value from jsonb_array_elements(p_policies) loop
    if p->>'type' = 'run' and (select count(*) from spend_reservations where pool=p_pool and scope=p->>'scope') >= (p->>'calls')::integer then return 'daily'; end if;
    -- Keep the timestamp bound in WHERE so spend_ledger_created can bound the scan.
    if coalesce((p->>'exclusive')::boolean,false) then
      select coalesce(sum(cost_usd),0) into spent from spend_ledger where created_at > (p->>'since')::timestamptz
        and (case when p->>'pool' = 'claude' then model like 'claude-%' else model not like 'claude-%' and model not like 'apify:%' end)
        and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')
        and (p->>'type' <> 'user' or user_id::text = p->>'userId')
        and (p->>'type' <> 'scope' or (user_id is null and kind like (p->>'scope') || '%'))
        and (p->>'type' <> 'run' or reservation_id in (select id from spend_reservations where scope=p->>'scope'));
    else
      select coalesce(sum(cost_usd),0) into spent from spend_ledger where created_at >= (p->>'since')::timestamptz
        and (case when p->>'pool' = 'claude' then model like 'claude-%' else model not like 'claude-%' and model not like 'apify:%' end)
        and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')
        and (p->>'type' <> 'user' or user_id::text = p->>'userId')
        and (p->>'type' <> 'scope' or (user_id is null and kind like (p->>'scope') || '%'))
        and (p->>'type' <> 'run' or reservation_id in (select id from spend_reservations where scope=p->>'scope'));
    end if;
    select coalesce(sum(case when p->>'type' = 'user' then mine_usd else usd end),0) into pending from spend_reservations where
      state = 'held' and pool = p->>'pool' and expires_at > clock_timestamp()
      and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')
      and (p->>'type' <> 'user' or user_id = p->>'userId')
      and (p->>'type' not in ('scope','run') or scope = p->>'scope');
    extra := case when p->>'pool' <> p_pool then 0
      when p->>'type' = 'user' then case when p->>'userId' = p_user then p_mine else 0 end
      when p->>'type' in ('scope','run') then case when p->>'scope' = p_scope then p_usd else 0 end else p_usd end;
    if p->>'type' = 'global' and p->>'total' is not null then
      select usd into strict total from spend_pool_totals where pool=p->>'pool';
      cap := (p->>'total')::numeric;
      if total >= cap or total + pending + extra > cap then return 'total'; end if;
    end if;
    cap := (p->>'cap')::numeric;
    spent := spent + coalesce((p->>'extra')::numeric,0);
    if spent >= cap or spent + pending + extra > cap then
      return case when p->>'type' = 'user' then 'user' when p->>'type'='free_pool' then 'allowance_pool' else 'daily' end;
    end if;
  end loop;
  insert into spend_reservations(id,pool,user_id,scope,usd,mine_usd,expires_at,tier)
    values(p_id,p_pool,p_user,p_scope,p_usd,p_mine,clock_timestamp() + p_ttl_ms * interval '1 millisecond',reservation_tier);
  if admission is not null then
    update entitlement_hunts set started_at=coalesce(started_at,clock_timestamp())
      where user_id=p_user::uuid and request_id=admission->>'admissionRequest'
        and (admission_token=(admission->>'admissionToken')::uuid or admission_token is null)
        and (started_at is not null or pending_until>clock_timestamp());
    -- Raising rolls back the hold too. No provider can run under an expired/replaced/released admission.
    if not found then raise exception 'Admission lease lost'; end if;
  end if;
  return 'ok';
end $$;
