/* Offline only. Run sequentially in this review worktree; every mutation is restored in finally. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const logs = path.resolve(process.argv[2] || path.join(root, 'mg0178-plant-logs'));
fs.mkdirSync(logs, { recursive: true });
const plants = [];
const plant = (name, file, from, to, test, selector) => plants.push({ name, file: `apps/api/${file}`, from, to, test, selector });
const stripe = 'src/billing/stripe.ts', rest = 'src/billing/stripe-rest.ts', env = 'src/env.ts', emails = 'src/billing/emails.ts';
plant('launch-route', 'src/app.ts', 'stripe: deps.entitlementsEnabled ? deps.billing.stripe : undefined', 'stripe: deps.billing.stripe', 'stripe-billing', 'flag off omits web checkout');
plant('launch-startup', env, '(production || stripe.some(Boolean)) && !stripe.every(Boolean)', 'false', 'billing-env', 'production fails closed');
plant('restricted-key', env, '/^rk_(test|live)_', '/^[sr]k_(test|live)_', 'billing-env', 'refuses invalid billing');
plant('return-origin', env, 'origin.origin !== env.BILLING_WEB_ORIGIN', 'false', 'billing-env', 'refuses invalid billing');
plant('sandbox-production', env, 'production && env.BILLING_SANDBOX_ENABLED', 'false', 'billing-env', 'refuses sandbox opt-in');
plant('rest-version', rest, '"Stripe-Version": STRIPE_VERSION', '"Stripe-Version": "2025-01-27.acacia"', 'stripe-billing', 'REST uses form encoding');
plant('rest-encoding', rest, 'body: form.toString()', 'body: JSON.stringify(fields)', 'stripe-billing', 'REST uses form encoding');
plant('signature-invalid', rest, 'let valid = false;', 'let valid = true;', 'stripe-billing', 'signature rejects invalid');
plant('signature-stale', rest, '> 300)', '> 300000)', 'stripe-billing', 'signature rejects stale');
plant('signature-raw', rest, '.update(raw).digest()', '.update(JSON.stringify(JSON.parse(Buffer.from(raw).toString("utf8")))).digest()', 'stripe-billing', 'signature accepts every');
plant('signature-rotation', rest, 'valid = match || valid;', 'valid = match;', 'stripe-billing', 'signature accepts every');
plant('checkout-cross-platform', stripe, 'if (member) throw', 'if (false) throw', 'stripe-billing', 'refuses active membership billed');
plant('checkout-ai', 'src/billing/routes.ts', 'if (!options.available?.())', 'if (false)', 'stripe-billing', 'refuses while AI is unavailable');
plant('checkout-customer-lock', stripe, '(lease_until is null or lease_until<clock_timestamp())', 'true', 'stripe-billing', 'concurrent checkouts across');
plant('checkout-stale-fence', stripe, 'and lease_token=$2 and lease_until>clock_timestamp() and not deleting returning user_id', 'and not deleting returning user_id', 'stripe-billing', 'stale checkout lease cannot clear');
plant('checkout-server-customer', stripe, 'mode: "subscription", customer, client_reference_id:', 'mode: "subscription", customer: "cus_other", client_reference_id:', 'stripe-billing', 'checkout monthly uses only');
plant('checkout-trial', stripe, 'mode: "subscription", customer, client_reference_id:', '"subscription_data[trial_period_days]": "14", mode: "subscription", customer, client_reference_id:', 'stripe-billing', 'checkout monthly uses only');
plant('checkout-month-price', 'src/entitlements.ts', 'monthlyUsdCents:999', 'monthlyUsdCents:1000', 'stripe-billing', 'checkout monthly uses only');
plant('checkout-year-price', 'src/entitlements.ts', 'annualUsdCents:5999', 'annualUsdCents:6000', 'stripe-billing', 'checkout yearly uses only');
plant('checkout-idempotency', stripe, '`checkout:${attempt.checkout_key}`', '`checkout:${randomUUID()}`', 'stripe-billing', 'ambiguous checkout retries');
plant('checkout-no-second-plan', stripe, 'if (row.checkout_plan !== plan)', 'if (false)', 'stripe-billing', 'open session blocks');
plant('portal-customer', stripe, 'const session = await this.transport.request<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer,', 'const session = await this.transport.request<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer: "cus_other",', 'stripe-billing', 'portal serves only');
plant('portal-cancel-consent', 'src/auth.ts', 'const billingManagement = deps.entitlementsEnabled &&', 'const billingManagement = false &&', 'stripe-billing', 'portal cancellation remains');
plant('event-dedupe', 'sql/032_entitlements.sql', 'if not found then return false;end if;', 'if false then return false;end if;', 'stripe-billing', 'web purchase SQL returns false');
plant('event-order', 'sql/032_entitlements.sql', 'excluded.event_at>entitlement_purchases.event_at', 'excluded.event_at<>entitlement_purchases.event_at', 'stripe-billing', 'out of order updated');
plant('event-period', stripe, 'const end = seconds(line.current_period_end)', 'const end = new Date(0)', 'stripe-billing', 'cancel at period end retains');
plant('event-cancel', stripe, 'seconds(eventAt).toISOString(), sub.cancel_at_period_end', 'seconds(eventAt).toISOString(), false', 'stripe-billing', 'cancel at period end retains');
plant('event-grace', stripe, '"active" : sub.status === "past_due" ? "grace"', '"active" : sub.status === "past_due" ? "expired"', 'stripe-billing', 'out of order updated');
plant('invoice-recovery', stripe, 'event.type === "invoice.paid" ? "active" : "grace"', 'event.type === "invoice.paid" ? "expired" : "grace"', 'stripe-billing', 'payment failure grants grace');
plant('event-delete', stripe, 'event.type === "customer.subscription.deleted" ? "expired" : undefined', 'undefined', 'stripe-billing', 'subscription deleted is expired');
plant('refund-partial', stripe, 'obj.refunded !== true || !Number.isSafeInteger(obj.amount) || Number(obj.amount) <= 0 || obj.amount_refunded !== obj.amount', 'false', 'stripe-billing', 'refund full=false');
plant('refund-full', stripe, 'override = "revoked"', 'override = "active"', 'stripe-billing', 'refund full=true');
plant('refund-period-memory', 'sql/039_web_refund_state.sql', "and previous.web_refunded_until>=p_expires", 'and false', 'stripe-billing', 'full refund remains revoked');
plant('unknown-event', stripe, 'if (!supported.includes(event.type)) return;', 'if (!supported.includes(event.type)) throw new Error("plant");', 'stripe-billing', 'unknown events return 200');
plant('webhook-no-money', stripe, 'await this.apply(event.id, event.created, sub, override);', 'await this.transport.request("POST", "/v1/refunds"); await this.apply(event.id, event.created, sub, override);', 'stripe-billing', 'webhooks never mutate');
plant('deletion-cancel', 'src/app.ts', 'await deps.billing.stripe.prepareDeletion(c.get("userId"));', 'void 0;', 'stripe-billing', 'deletion cancels before account');
plant('deletion-failure-queue', stripe, 'if ((await this.subscription(subscriptionId)).status !== "canceled") return false;', 'if (false) return false;', 'stripe-billing', 'Stripe failure=true retains');
plant('deletion-retry', stripe, 'for (const row of pending.rows) await this.cancel(row.subscription_id);', 'for (const row of []) await this.cancel(row.subscription_id);', 'stripe-billing', 'Stripe failure=true retains');
plant('deletion-refunded', stripe, "where user_id=$1 and platform='web'\n", "where user_id=$1 and platform='web' and state='active'\n", 'stripe-billing', 'deletion cancels a refunded');
plant('consent-retention', 'sql/038_web_billing.sql', "interval '3 years'", "interval '1 year'", 'stripe-billing', 'checkout monthly uses only');
plant('consent-deidentify', 'sql/038_web_billing.sql', 'where subject=old.id::text;', 'where false;', 'stripe-billing', 'deidentifies consent');
plant('admin-pending-read', 'src/admin.ts', 'select subscription_id from billing_pending_cancellations order by subscription_id', 'select subscription_id from billing_pending_cancellations where false order by subscription_id', 'stripe-billing', 'pending cancellations are admin');
plant('email-flag', emails, 'if (!this.enabled) return { sent: 0 };', '', 'billing-emails', 'flag off sends nothing');
plant('email-once', emails, 'on conflict do nothing returning user_id', 'returning user_id', 'billing-emails', 'trial-ending once across');
plant('email-trial-window', emails, "$1::timestamptz+interval '1 day'", "$1::timestamptz+interval '0 days'", 'billing-emails', 'outside its timing window at 24');
plant('email-trial-ended-window', emails, "$1::timestamptz-interval '1 day'", "$1::timestamptz-interval '3 days'", 'billing-emails', 'old trial endings');
plant('email-year-window', emails, "$1::timestamptz+interval '15 days'", "$1::timestamptz+interval '7 days'", 'billing-emails', 'yearly renewal outside window');
plant('email-price-window', emails, 'ahead < 7 * 86400000', 'ahead < 1 * 86400000', 'billing-emails', 'price notice outside');
plant('internal-auth', 'src/billing/notifications.ts', 'jobs.token.length < 32 || got.length !== expected.length || !timingSafeEqual(got, expected)', 'false', 'billing-emails', 'internal sweep and price notice require');
plant('apple-mount', 'src/billing/notifications.ts', 'if (options.apple) app.post', 'if (true) app.post', 'billing-notifications', 'store endpoints absent when unconfigured');
plant('apple-offline-signature', 'src/billing/apple.ts', 'await this.verifier.verifyAndDecodeNotification(jws)', 'JSON.parse(Buffer.from(jws.split(".")[1]!,"base64url").toString("utf8"))', 'billing-notifications', 'tampered outer JWS');
plant('google-audience', 'src/billing/google-auth.ts', 'audience: this.audience,', '', 'billing-notifications', 'Google OIDC rejects wrong audience');
plant('google-identity', 'src/billing/google-auth.ts', 'payload.email !== this.email || payload.email_verified !== true', 'false', 'billing-notifications', 'Google OIDC rejects wrong identity');
plant('additive-migration', 'sql/039_web_refund_state.sql', 'alter table entitlement_purchases add column web_refunded_until timestamptz;', 'alter table entitlement_purchases add column web_refunded_until timestamptz; delete from entitlement_purchases;', 'billing-migration', 'upgrade 567e1e4 additively');
plant('central-copy', 'src/billing/routes.ts', 'error: MEMBERSHIP_COPY.billingInvalid', 'error: "A sentence outside the copy module."', 'stripe-billing', 'billing errors use the UNCLEANED');

const selected = process.argv[3] ? plants.filter(p => new RegExp(process.argv[3]).test(p.name)) : plants;
if (!selected.length) throw Error('No plants matched');
const originals = new Map([...new Set(plants.map(p => p.file))].map(f => [f, fs.readFileSync(path.join(root, f))]));
const sha = b => createHash('sha256').update(b).digest('hex');
const restore = () => { for (const [f, bytes] of originals) if (sha(fs.readFileSync(path.join(root, f))) !== sha(bytes)) fs.writeFileSync(path.join(root, f), bytes); };
function run(p, phase) {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', `test/${p.test}.test.ts`, '--maxWorkers=2', '--minWorkers=1', '--cache=false', '-t', p.selector],
    { cwd: path.join(root, 'apps/api'), encoding: 'utf8', timeout: 120000, env: { ...process.env, NO_COLOR: '1' } });
  fs.writeFileSync(path.join(logs, `${p.name}-${phase}.log`), (result.stdout || '') + (result.stderr || '') + (result.error ? String(result.error) : ''));
  return result;
}
const results = [];
try {
  for (const p of selected) {
    restore(); const baseline = run(p, 'baseline');
    const count = Number((baseline.stdout || '').match(/Tests\s+(\d+) passed/)?.[1] || 0);
    if (baseline.status !== 0 || count < 1) throw Error(`Baseline not green/nonempty: ${p.name}`);
    const source = originals.get(p.file).toString('utf8').replace(/\r\n/g, '\n');
    if (!source.includes(p.from)) throw Error(`Missing mutation anchor: ${p.name}`);
    fs.writeFileSync(path.join(root, p.file), source.split(p.from).join(p.to));
    const mutant = run(p, 'plant'); restore();
    const killed = mutant.status !== 0 && !mutant.error && /AssertionError|expected .* to |Received promise (?:resolved|rejected)/.test((mutant.stdout || '') + (mutant.stderr || ''));
    const result = { plant: p.name, baselineExit: baseline.status, baselineTests: count, plantExit: mutant.status, killed, restored: true };
    results.push(result); fs.appendFileSync(path.join(logs, 'plants.jsonl'), JSON.stringify(result) + '\n'); process.stdout.write(JSON.stringify(result) + '\n');
  }
} finally {
  restore();
  fs.writeFileSync(path.join(logs, 'restoration.json'), JSON.stringify([...originals].map(([file, bytes]) => ({ file, before: sha(bytes), after: sha(fs.readFileSync(path.join(root, file))) })), null, 2) + '\n');
  fs.writeFileSync(path.join(logs, 'summary.json'), JSON.stringify({ defined: plants.length, executed: results.length, killed: results.filter(r => r.killed).length, results }, null, 2) + '\n');
}
process.exitCode = results.some(r => !r.killed) ? 1 : 0;
