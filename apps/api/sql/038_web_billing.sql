-- MG-0178: additive billing records. No purchase, trial, admission or ledger backfill.
alter table entitlement_purchases drop constraint entitlement_purchases_platform_check;
alter table entitlement_purchases add constraint entitlement_purchases_platform_check check(platform in ('android','ios','web'));

create table billing_customers (
  user_id uuid primary key references users(id) on delete cascade,
  customer_id text unique,
  creation_key uuid not null default gen_random_uuid(),
  creation_started_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  deleting boolean not null default false,
  checkout_key uuid,
  checkout_started_at timestamptz,
  checkout_plan text check(checkout_plan in ('monthly','yearly')),
  checkout_id text,
  checkout_url text,
  checkout_expires_at timestamptz
);
-- This queue intentionally contains ONLY subscription IDs, with no account foreign key.
create table billing_pending_cancellations (subscription_id text primary key);
create table billing_purchase_consents (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  terms_version text not null,
  plan text not null check(plan in ('monthly','yearly')),
  amount_cents integer not null check(amount_cents in (999,5999)),
  currency text not null check(currency='usd'),
  recorded_at timestamptz not null default clock_timestamp(),
  retain_until timestamptz not null default (clock_timestamp()+interval '3 years')
);
create index billing_consents_subject on billing_purchase_consents(subject);
-- Never store the customer, checkout ID, email, name, or address in a consent row.
create function billing_deidentify_consents() returns trigger language plpgsql as $$
begin
  update billing_purchase_consents set subject='sha256:'||encode(sha256(convert_to('dandelist-consent:'||old.id::text,'UTF8')),'hex')
    where subject=old.id::text;
  return old;
end $$;
create trigger billing_deidentify_consents before delete on users for each row execute function billing_deidentify_consents();

-- A durable attempt is claimed before Resend. Ambiguous attempts are never sent twice.
create table billing_email_events (
  user_id uuid not null references users(id) on delete cascade,
  event_key text not null,
  kind text not null check(kind in ('trial_ending','trial_ended','yearly_renewal','price_change')),
  attempted_at timestamptz not null default clock_timestamp(),
  outcome text not null default 'claimed' check(outcome in ('claimed','sent','failed')),
  primary key(user_id,event_key)
);
