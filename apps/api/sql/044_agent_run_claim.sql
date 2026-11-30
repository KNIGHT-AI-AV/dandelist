-- The live request identity covers everything sent to the hunt. Keep it separate from the 24-hour result cache.
alter table agent_runs add column if not exists intent_key text;
create index if not exists agent_runs_running_intent on agent_runs(user_id, intent_key) where status = 'running' and intent_key is not null;

create or replace function agent_reusable_run(p_user uuid, p_key text, p_old_key text, p_price boolean,
  p_since timestamptz, p_intent text, p_stale_before timestamptz) returns setof agent_runs language sql stable as $$
  select r.* from agent_runs r where r.user_id = p_user and (
    (r.status = 'done' and r.created_at > p_since and (r.cache_key = p_key or (r.cache_key = p_old_key and
      (r.draft->>'kind' in ('own', 'do', 'visit') or (not p_price and r.draft->>'worth' in ('money', 'priceless'))))))
    or (r.status = 'running' and r.intent_key = p_intent and r.created_at > p_stale_before)
  ) order by (r.status = 'running') desc, r.created_at desc limit 1
$$;

-- Serialize the recheck, allowance and insert across API instances. There is no network work in this transaction.
create or replace function agent_claim_run(p_user uuid, p_key text, p_old_key text, p_price boolean, p_since timestamptz,
  p_intent text, p_stale_before timestamptz, p_now timestamptz, p_draft jsonb, p_answers jsonb, p_cap int,
  p_request text, p_fingerprint text, p_token uuid)
returns table(outcome text, run jsonb) language plpgsql as $$
declare existing_run agent_runs%rowtype; decision text;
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
  insert into agent_runs(user_id, cache_key, intent_key, draft, answers, created_at, updated_at)
    values(p_user, p_key, p_intent, p_draft, p_answers, p_now, p_now) returning * into existing_run;
  return query select 'claimed'::text, to_jsonb(existing_run);
end $$;
