import type { LegalSection } from "../components/legal";

/** Contact data stays outside the copy sent for cleaning. Resolve only when displaying legal text. */
export const SUPPORT_EMAIL = "build@knightaiav.com";
export const renderLegalText = (text: string): string => text.replaceAll("{supportEmail}", SUPPORT_EMAIL);

/**
 * Public privacy policy and terms, shown together at /legal. All wording is included in the MG-0182 manifest;
 * Part B supplies the owner's required aitextclean.com Copy Output receipts. Meta's app dashboard uses:
 * https://dandelist.knightaiav.com/legal?section=deletion
 */

/** All text in this file awaits the MG-0182 Part B Copy Output receipts. */
export const LEGAL_COPY_STATUS = "UNCLEANED";
export const PRIVACY_UPDATED = "Last updated November 28, 2026";
export const PRIVACY: LegalSection[] = [
  {
    heading: "What Dandelist is",
    body: [
      "Dandelist is an open-source app from Knight AI+AV LLC, with a free plan and optional membership. You list the things you want, an AI agent can read pages to help check prices, and the app shows costs and estimates for keeping them.",
    ],
  },
  {
    heading: "What we collect",
    body: [
      "Your email address, so you can sign in. If you sign in with Apple, Google, GitHub or Facebook, we receive your email address and, when the service shares it, your name. From Facebook we ask only for your public profile and your email address.",
      "Facebook sign-in is only for accounts already linked to it. New Facebook sign-ups and links are unavailable. You can use email or another available sign-in option.",
      "If you add them in Settings, a display name, a profile photo and where you would like to live. You can change or remove each of them at any time.",
      "The wishes you add: what you describe, the prices and sources the agent found, and the choices you make, such as your monthly amount, your timeline and your theme.",
      "Before you create an account, your picks and your first wish are kept on your device, not in an account. To preview your list, the app sends your picks to our server, which adds them up without AI. Nothing you add goes to an AI service until you have an account and have agreed to how Dandelist uses AI; your first wish is priced after that. We don't store your picks; they join an account only when you save your list to one.",
      "If you send us a report with Help, we keep a picture of the screen you were on, your latest conversation, your list and the app's state, so we can see what went wrong. Only our team sees them, and deleting your account deletes them.",
    ],
  },
  {
    heading: "How the agent uses your words",
    body: [
      "To help price a wish, we send what you type, your answers and relevant saved wishes, chat context and memory to Anthropic's Claude API, using Claude Haiku 5.5. Page content the agent reads and real photos it checks may also be sent to Claude.",
      "This pilot has no Meta AI fallback. Live web search, voice input, image generation, upscaling and cutouts are unavailable. The agent can still read pages to check prices. AI spending is limited to $0.05 per request. The free plan has a $0.25 per person per UTC day limit; trial and member plans have their own daily limits. These are service limits, not fees charged to you.",
      "When you ask for facts about your list in Settings, we send your wishes and the place you would like to live, so the agent can write them.",
      "In the chat, your Dandy keeps a few short lines about you for next time, such as who your gifts are for or what you love, read from what you tell it. It is told to leave out your health, beliefs, income, debts and contact details, and lines that look like an address, a phone number, an email or a money figure are dropped. You can see and remove each line in Settings, and they are deleted with your account.",
      "Anything you include in messages, photos or page content may be sent to Claude. Anthropic's default policy is not to train models on API inputs or outputs.",
      "Before you use AI, we ask you to agree to the current notice and confirm that you are 18 or older. A change to the AI provider or how your data is used can require a new agreement. No AI request is sent before you agree. We keep the notice version and when you agreed with your account, so your current agreement works across devices.",
    ],
  },
  {
    heading: "What we don't do",
    body: [
      "We don't sell your data or show ads. We don't connect to your bank or ask for financial details. We don't post anything to Facebook or any other account you sign in with.",
    ],
  },
  {
    heading: "How we see what works and what breaks",
    body: [
      "We use PostHog to see how the app is used and to fix what goes wrong: which screens open, where you tap, errors and crashes, and recordings of how the screens looked, with every text field hidden while you type. They're tied to your account by an ID, never your email address or name, and PostHog doesn't keep your IP address.",
      "For each request to the agent we also note which model ran, how much it read and wrote, and what it cost, but not what you wrote.",
    ],
  },
  {
    heading: "Where your data lives",
    body: [
      "Our servers and database run on Amazon Web Services in the United States. The website is served by Cloudflare. Sign-in codes are emailed through Resend. Usage analytics are kept by PostHog in the United States.",
    ],
  },
  {
    id: "membership-privacy",
    heading: "Membership and payment records",
    body: [
      "Web payments are processed by Stripe. When store purchases launch, Apple will process iPhone purchases and Google will process Android purchases. Dandelist does not receive full card numbers.",
      "We keep purchase records to check membership and its renewal or cancellation. For web checkout, we also keep a consent record of the plan, the price shown in US dollars, the terms version and the time. These consent records are kept for at least 3 years, with no automatic deletion after that period.",
      "When you delete your account, its purchase records are deleted. Web purchase consent records remain: your account ID is replaced with a one-way hash of that ID. The plan, price, terms version and time remain. Consent records contain no email, name, address, Stripe customer ID or checkout session ID.",
      "We record when membership invitations are shown, opened, dismissed or chosen, and when you open the app, only to limit and space invitations. These events are kept until you delete your account, when they are deleted with it. There is no automatic earlier expiry.",
      "Membership invitations never use income, comfort or savings data to decide whom to invite.",
    ],
  },
  {
    id: "deletion",
    heading: "Deleting your data",
    body: [
      "You can delete your account at any time in the app: open Settings, choose Delete account under Account, and confirm. That removes your account and every wish on it, along with your profile, your conversations and every sign-in account linked to it, Facebook included.",
      "If you signed in with Facebook, you can also remove Dandelist under Apps and websites in your Facebook settings. That stops Facebook sharing anything more with us; to remove what we already hold, delete your account as above.",
      "If you can't open the app, email {supportEmail} from the address on your account and we will delete it within 30 days.",
      "Pre-account picks stored on your device are cleared when you delete the app or your browser data.",
      "Deleting your account automatically cancels its web subscription. If cancellation cannot reach Stripe at that moment, we keep only the subscription ID to retry. A store subscription must be cancelled separately in Apple's subscription settings on iPhone or Google Play subscriptions on Android. The web purchase consent records described above are kept after deletion.",
    ],
  },
  {
    heading: "Contact",
    body: ["Questions about privacy: {supportEmail}."],
  },
];

export const TERMS_UPDATED = "Last updated November 28, 2026";
export const TERMS: LegalSection[] = [
  {
    heading: "Using Dandelist",
    body: [
      // 18 and over: Meta's Model API terms require it of every end user.
      "Dandelist is operated by Knight AI+AV LLC, for anyone 18 or older. There is a free plan and optional membership. Its source code is open under the MIT License. By using the app, you agree to these terms.",
    ],
  },
  {
    heading: "Prices are a guide",
    body: [
      "The agent checks prices on sellers' own pages and shows when each one was checked. Prices change, and some figures are estimates; the app labels them as such. Always confirm the price with the seller before you buy.",
      "Dandelist helps you plan. It is not financial, tax or legal advice, and it doesn't buy anything for you.",
    ],
  },
  {
    heading: "Your account",
    body: [
      "Keep your sign-in secure. Don't use the app to break the law, to overload it, or to get around its limits. We may limit or close accounts that do.",
    ],
  },
  {
    id: "membership",
    heading: "Membership",
    body: [
      "Creating an account is free. The free plan includes 3 researched wishes and 10 concierge messages a month, one pick a week and no photo retakes. You can save wishes without research and keep reading and editing your saved wishes without membership.",
      "Membership includes 20 researched wishes a month, including price re-checks, 200 concierge messages a month, 15 photo retakes a month and one pick a day. Fair use, daily limits and the shared AI limits still apply. An allowance does not guarantee that AI is available.",
      "Monthly allowances reset at the start of each UTC calendar month, even on a yearly plan. The free pick allowance resets at the start of each UTC week, on Monday. Member picks are limited to one per calendar day; the app shows when your next pick is available. Unused allowances do not carry over. Your allowance and reset time are shown in the app.",
      "On the web, membership costs $9.99 a month or $59.99 a year, in US dollars. Web payments are processed by Stripe. When store purchases launch, Apple or Google will show the store price and billing terms before you buy.",
      "The web trial lasts 14 days and needs no payment method. Nothing is charged, and the free plan resumes at the end unless you separately choose to pay. There is one trial per account; an account with a previous purchase cannot start this trial. The trial includes 10 researched wishes, 60 concierge messages and 5 photo retakes for the trial, plus one pick a day. These trial allowances do not restart each month.",
      "Paid plans renew automatically at the billed price until cancelled. You can cancel at any time. Access continues to the end of the paid period, then the free plan resumes. Cancelling membership deletes nothing from your account.",
      "For a web subscription, open Settings, then Manage membership to use Stripe's portal. For an iPhone subscription, use Apple's subscription settings. For an Android subscription, use Google Play subscriptions.",
      "For an iPhone purchase, use Apple's refund process. For an Android purchase, use Google Play's refund process. For a web purchase, ask through Help; requests are reviewed case by case.",
      "If you are in the EU or UK, you may have a legal right to withdraw from a web purchase within 14 days, which you can exercise through Help.",
      "We give notice ahead of a price change. For web subscriptions, we send email 7 to 30 days before the change. Apple and Google handle their own price-change consent for store subscriptions.",
      "Deleting your account automatically cancels a web subscription; if Stripe cannot be reached, cancellation is queued for retry. Deleting your account does not cancel a store subscription: cancel it in Apple's subscription settings on iPhone or Google Play subscriptions on Android.",
    ],
  },
  {
    heading: "Other sites",
    body: ["Links and images come from sellers and other sites. We don't control those sites and aren't responsible for them."],
  },
  {
    heading: "No warranty",
    body: [
      "The app is provided as is, without warranties of any kind. To the extent the law allows, Knight AI+AV LLC isn't liable for losses that come from using it.",
    ],
  },
  {
    heading: "Changes and contact",
    body: ["We may update these terms and will change the date above when we do. Questions: {supportEmail}."],
  },
];

/** Current wording for the existing optional history section; retention and feature gates are unchanged. */
export const CHAT_CONTINUITY_PRIVACY = "We keep temporary copies of chat text and the information used to answer it on our server. This lets the app continue a conversation using saved context. Each copy expires 30 days after it is created. Continuing a conversation can create a new copy.";
