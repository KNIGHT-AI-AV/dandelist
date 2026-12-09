-- A research that found nothing to price is never served again from the cache (production 2026-12-09: a Rolex research
-- found no price, and typing the same wish again replayed that empty answer for a day, with no new research). Money and
-- priceless answers need no options and are still reused. Otherwise unchanged from 044_agent_run_claim.sql.
create or replace function agent_reusable_run(p_user uuid, p_key text, p_old_key text, p_price boolean,
  p_since timestamptz, p_intent text, p_stale_before timestamptz) returns setof agent_runs language sql stable as $$
  select r.* from agent_runs r where r.user_id = p_user and (
    (r.status = 'done' and r.created_at > p_since and (r.cache_key = p_key or (r.cache_key = p_old_key and
      (r.draft->>'kind' in ('own', 'do', 'visit') or (not p_price and r.draft->>'worth' in ('money', 'priceless')))))
      and (coalesce(r.draft->>'worth', '') in ('money', 'priceless')
        or (jsonb_typeof(r.result->'options') = 'array' and jsonb_array_length(r.result->'options') > 0)))
    or (r.status = 'running' and r.intent_key = p_intent and r.created_at > p_stale_before)
  ) order by (r.status = 'running') desc, r.created_at desc limit 1
$$;
