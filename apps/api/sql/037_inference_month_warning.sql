-- Durable, cross-instance warning dedupe; no identities or user data.
create table inference_month_warnings (
  month_start timestamptz primary key,
  spend_usd numeric not null,
  ceiling_usd numeric not null
);
create function inference_month_warning(p_at timestamptz,p_ceiling numeric) returns jsonb language plpgsql as $$
declare start_at timestamptz; spent numeric;
begin
  if p_ceiling is null or p_ceiling<=0 then return null; end if;
  start_at:=date_trunc('month',p_at at time zone 'UTC') at time zone 'UTC';
  select coalesce(sum(cost_usd),0) into spent from spend_ledger
    where model like 'claude-%' and created_at>=start_at
      and created_at<(date_trunc('month',p_at at time zone 'UTC')+interval '1 month') at time zone 'UTC';
  if spent < p_ceiling * 0.8 then return null; end if;
  insert into inference_month_warnings values(start_at,spent,p_ceiling) on conflict do nothing;
  if not found then return null; end if;
  return jsonb_build_object('monthStartMs',extract(epoch from start_at)*1000,'spendUsd',spent,
    'ceilingUsd',p_ceiling,'percent',spent/p_ceiling*100);
end $$;
