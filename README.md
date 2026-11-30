# Dandelist

Price the life you want.

[![Historical Dandelist screenshots from the hackathon demo](docs/hero.jpg)](https://dandelist.knightaiav.com/film/)

Save what you want, from a camera to a month somewhere warm. Add upfront and running costs, then see how they fit your plan.

## Try it

- [Free web app](https://dandelist.knightaiav.com)
- [iPhone preview on TestFlight](https://testflight.apple.com/join/tuh4Jxkw)
- [Android preview APK](https://github.com/KNIGHT-AI-AV/dandelist/releases/tag/android-29)
- [Original hackathon demo](https://dandelist.knightaiav.com/film/)
- API: https://api.dandelist.knightaiav.com

Sign in, then review and accept how Dandelist uses AI before starting AI research. A six-digit email code is one way to sign in.

## What it does

- **A first look before you sign in.** Explore example wishes, compare pairs and set a monthly amount. Your first wish stays on your device until you sign in and accept how Dandelist uses AI.
- **Enter a price or ask for help estimating it.** When Dandelist can check a seller's price, it shows the source and date. Unconfirmed research prices are labelled as estimates.
- **Plan for running costs.** Add recurring costs such as insurance, upkeep or utilities. The plan uses the amounts on your list to estimate what you would need upfront and each month.

## Research availability

The hosted app uses Claude for AI-assisted research when capacity is available. Live web search, voice input, image generation and cutouts are unavailable. You can save wishes manually when research is unavailable. The original hackathon film shows an earlier build. [Current privacy notice](https://dandelist.knightaiav.com/privacy/)

## Architecture

```
apps/mobile     Expo (React Native) app for iOS, Android and web; Expo Router
apps/api        Hono API on Node: auth, wishes, the price agent, the dream builder, spend caps
packages/meta   Model clients, including Claude and the original Meta integrations
packages/cost   The cost engine: money in cents, recurring costs, plans; fully unit tested
packages/catalogue  The onboarding catalogue and the dream builder's wire contract
infra/aws       Provisioning and deploy scripts (App Runner, RDS Postgres, S3, CodeBuild)
```

- The web app is a static export on Cloudflare Pages. The API runs on AWS App Runner with Postgres on RDS; found images are stored in S3.
- The API checks model requests against spending limits and per-account allowances.

## Run it locally

You need Node 22 and Corepack.

```
corepack pnpm install
corepack pnpm test
```

API (uses an in-memory Postgres, prints sign-in codes to the console):

The example below configures the historical Meta integration in this public checkout. The hosted app uses the configuration described above.

```
cp apps/api/.env.example apps/api/.env.development
MODEL_API_KEY=your-meta-key corepack pnpm --filter @dandelist/api dev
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
