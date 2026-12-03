# Web billing configuration

Membership remains off (`ENTITLEMENTS_ENABLED=0`). These server settings prepare a later coordinated launch; setting them does not enable membership. Never put Stripe credentials or these settings in a client bundle. This change creates no Stripe resources and changes no account settings.

| Setting | Purpose |
| --- | --- |
| `STRIPE_PORTAL_CONFIGURATION_ID` | Required alongside the other web billing settings when membership is enabled. Must be `bpc_` followed by one or more ASCII letters or digits. Every portal session sends it as `configuration`. Supply a dedicated Dandelist configuration with the approved Dandelist plans and legal links; the shared account's Default portal offers another product. |
| `STRIPE_MANAGED_PAYMENTS` | Optional. Only the exact string `1` adds `managed_payments[enabled]=true` to newly created Checkout Sessions. Unset, empty, `0`, `true`, `on`, `yes`, and values with surrounding spaces do not add the field. With the switch off, the form-encoded Checkout body is unchanged. |

With membership enabled, production web billing requires restricted `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_MONTHLY_PRICE_ID`, `STRIPE_PORTAL_CONFIGURATION_ID`, and `BILLING_WEB_ORIGIN`. `STRIPE_YEARLY_PRICE_ID` is optional for an existing annual subscription record. New web purchases are monthly. Development requires the complete group if any member is supplied. With membership off, stale or incomplete billing settings construct no providers.

For a native-store launch, set `BILLING_NATIVE_ONLY=1` with at least one fully configured Apple or Google verifier. Leave the Stripe group empty and Managed Payments disabled. Members can read their plan and allowances on the website. Checkout, billing portal and web trials are unavailable in this mode. Deployments serving existing Stripe subscribers should keep web billing configured so those subscribers can manage their plans.

Portal ownership, return URL, and configuration come from the server. The portal route rejects client-supplied fields, including `customer`, `return_url`, and `configuration`. A valid ID format cannot prove that the ID belongs to Dandelist: its approved products, legal links, and live/test mode require a separate account review before launch.

## Managed Payments

Before enabling the switch, the account owner must activate Managed Payments and accept its terms in Stripe, and the products must meet the eligibility and tax-code requirements. Discovery found it offered but not enabled on the shared account; the quoted 3.5% add-on fee is discovery evidence, not an activation or new price check. Existing subscriptions are ineligible; this setting applies to new sessions. Existing open sessions are reused unchanged. Coordinate a switch change with outstanding Checkout attempts: durable idempotency retries must keep the same parameters.

[Stripe's integration update guide](https://docs.stripe.com/payments/managed-payments/update-checkout) lists the unsupported subscription-session parameters:

- `adaptive_pricing`, `automatic_tax`, `tax_id_collection`, `subscription_data.default_tax_rates`;
- `payment_method_configuration`, `payment_method_types`;
- `customer_update[name]`, `customer_update[address]`;
- `shipping_address_collection`, `shipping_options`;
- `subscription_data.application_fee_percent`, `subscription_data.on_behalf_of`, `subscription_data.transfer_data`;
- `subscription_data.invoice_settings`, `invoice_creation`.

The current Checkout builder sends none of them. Tests also exclude `excluded_payment_method_types`, listed for one-time payments. Keep `subscription_data[metadata][user_id]`: metadata is allowed and supplies the existing account binding. The enabled request adds only `managed_payments[enabled]=true`.

## Webhooks and refunds

The [Managed Payments Checkout guide](https://docs.stripe.com/payments/managed-payments/set-up#handle-post-payment-events) documents the ordinary completed and asynchronous Checkout events. The [subscription webhook guide](https://docs.stripe.com/billing/subscriptions/webhooks) retains subscription lifecycle events and `invoice.paid` / `invoice.payment_failed`. No additional Managed Payments event decoder is required by these guides. Dandelist continues to acknowledge asynchronous Checkout hints without granting access from them; verified subscription state and paid invoices remain authoritative.

The decoder is unchanged: [invoices](https://docs.stripe.com/api/invoices/object) identify the subscription through `parent.subscription_details.subscription`; [charges](https://docs.stripe.com/api/charges/object) expose the PaymentIntent and cumulative refund amounts. The existing refund path resolves InvoicePayment to Invoice to Subscription, verifies customer and price ownership, and revokes only on a full refund. Partial refunds retain access. The switch adds no new assumption about invoice tax totals or charge currency.

[Managed Payments refund support](https://docs.stripe.com/payments/managed-payments/how-it-works#refund-support) allows Stripe/Link to issue refunds and includes applicable customer tax. Those refunds must reach the same authenticated full-refund path. This code adds an offline regression covering incomplete/delayed completion, paid-invoice activation, partial-refund retention, and full-refund revocation. It does not establish live payment or refund acceptance.

Keep the request and future Dandelist webhook endpoint pinned to `2026-11-18.endive`. Other products' endpoints remain on their own configured versions; the shared account default does not change this endpoint's contract. No public billing launch, provider request, resource creation, or account activation is part of this configuration work.
