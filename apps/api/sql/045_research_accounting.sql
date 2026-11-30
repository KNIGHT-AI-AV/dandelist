-- Old rows and the original 14-argument claim remain usable by the rollback image.
alter table agent_runs add column if not exists admission_tier text
  check (admission_tier in ('pilot', 'free', 'trial', 'member', 'staff'));
create index if not exists spend_reservations_research_scope on spend_reservations(scope)
  where pool = 'claude' and scope like 'research:%';

create or replace function agent_claim_run(p_user uuid, p_key text, p_old_key text, p_price boolean, p_since timestamptz,
  p_intent text, p_stale_before timestamptz, p_now timestamptz, p_draft jsonb, p_answers jsonb, p_cap int,
  p_request text, p_fingerprint text, p_token uuid, p_pilot_tier text)
returns table(outcome text, run jsonb) language plpgsql as $$
declare existing_run agent_runs%rowtype; decision text; run_tier text := p_pilot_tier;
begin
  -- Compatible with the key-share lock on users taken by entitlement foreign-key checks.
  perform 1 from users where id = p_user for no key update;
  select * into existing_run from agent_reusable_run(p_user, p_key, p_old_key, p_price, p_since, p_intent, p_stale_before);
  if found then
    return query select 'reuse'::text, to_jsonb(existing_run);
    return;
  end if;

  if p_request is not null then
    decision := entitlement_admit(p_user, 'hunt', p_request, p_fingerprint, p_token);
    if decision <> 'admitted' then
      return query select decision, null::jsonb;
      return;
    end if;
  end if;
  if p_cap is null or (select count(*) from agent_runs where user_id = p_user and created_at > p_since) >= p_cap then
    if p_request is not null then perform entitlement_release(p_user, p_request, p_token); end if;
    return query select case when p_cap is null then 'not_ready' else 'daily_limit' end, null::jsonb;
    return;
  end if;

  update agent_runs set status = 'error', error = 'That took too long. Try again.', result = null, updated_at = p_now
    where user_id = p_user and intent_key = p_intent and status = 'running' and created_at <= p_stale_before;
  if p_request is not null then
    -- Use the period written by the successful admission under the same account lock.
    -- A subsequent wall-clock expiry or tier change must not relabel this work.
    select case when entitlement_staff_source(p_user) is not null then 'staff'
      when h.period_key = 'trial:hunt' then 'trial'
      when h.period_key like 'free:%' then 'free'
      when h.period_key ~ '^[0-9]{4}-[0-9]{2}$' then 'member' end into run_tier
      from entitlement_hunts h where h.user_id = p_user and h.request_id = p_request and h.kind = 'hunt';
  end if;
  insert into agent_runs(user_id, cache_key, intent_key, draft, answers, created_at, updated_at, admission_tier)
    values(p_user, p_key, p_intent, p_draft, p_answers, p_now, p_now, run_tier) returning * into existing_run;
  return query select 'claimed'::text, to_jsonb(existing_run);
end $$;
