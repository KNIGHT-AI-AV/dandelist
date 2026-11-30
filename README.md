# Dandelist

Price the life you want.

[![Dandelist on iPhone: this or that, the list with real photos, and one wish's price over time](docs/hero.jpg)](https://dandelist.knightaiav.com/film/)

[Watch the 3-minute demo film](https://dandelist.knightaiav.com/film/)

Keep a list of what you want, from a camera to a month somewhere warm. Dandelist helps you estimate what each wish costs upfront and over time, then uses those figures to plan when you could afford it.

Dandelist runs on iPhone, Android and the web from one codebase, with sign-in by email code, Apple, Google or GitHub.

## Try it

- Demo film, 3 minutes: https://dandelist.knightaiav.com/film/
- Web app, nothing to install: https://dandelist.knightaiav.com
- iPhone: install TestFlight from the App Store, then open https://testflight.apple.com/join/tuh4Jxkw on the iPhone, tap Accept, then Install.
- Android: on your phone, open the [Android 29 release](https://github.com/KNIGHT-AI-AV/dandelist/releases/tag/android-29), download dandelist-android-29.apk and open it. Android asks once to allow installs from your browser.
- API: https://api.dandelist.knightaiav.com

Sign in, then review and accept how Dandelist uses AI before starting AI research. A six-digit email code is one way to sign in.

## What it does

- **A first look before you sign in.** Explore example wishes, compare pairs and set a monthly amount. Your first wish stays on your device until you sign in and accept how Dandelist uses AI.
- **Prices with sources.** When Dandelist can confirm a price on a seller's page, it shows the source and check date. It labels unconfirmed research prices as estimates. You can also enter your own price.
- **What it costs to keep.** Running costs are itemised: property tax, insurance, upkeep, utilities, fuel, staff. Each line shows how it was worked out and links to the published rate it used, priced for where you live.
- **A dream builder.** Describe a home, a car or a service in plain words. The chat helps narrow down what you want and shows price options or estimates where available.
- **The plan.** Upfront cost, monthly running costs and the month when everything on the list is yours, from a tested cost engine rather than model guesses.

## How it uses AI

As of November 29, 2026, the hosted app is configured to use Claude only. It uses AI to interpret wishes and help prepare price options when the account has accepted the AI notice and the service has capacity. Manual wish entry is available when that capacity runs out.

## Architecture

```
apps/mobile     Expo (React Native) app for iOS, Android and web; Expo Router
apps/api        Hono API on Node: auth, wishes, the price agent, the dream builder, spend caps
packages/meta   Model clients, including the Claude adapter and the original Meta integration
packages/cost   The cost engine: money in cents, recurring costs, plans; fully unit tested
packages/catalogue  The onboarding catalogue and the dream builder's wire contract
infra/aws       Provisioning and deploy scripts (App Runner, RDS Postgres, S3, CodeBuild)
```

- The web app is a static export on Cloudflare Pages. The API runs on AWS App Runner with Postgres on RDS; found images are stored in S3.
- The API checks model requests against the configured spending limits and per-account allowances.

## Run it locally

You need Node 22 and Corepack.

```
corepack pnpm install
corepack pnpm test
```

API (uses an in-memory Postgres, prints sign-in codes to the console):

```
cp apps/api/.env.example apps/api/.env.development
corepack pnpm --filter @dandelist/api dev
```

App on the web:

```
cd apps/mobile
npx expo start --web --port 8081
```

## Built during the event

Dandelist was built from scratch for the Meta Global AI Developer Hackathon. The repository was created empty, and all code, design and content were made during the build period.

## License

MIT. See [LICENSE](LICENSE).
