import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { ALLOWANCE_CAPS, MEMBERSHIP_PRICES } from "../src/entitlements";
import { BILLING_TERMS_VERSION } from "../src/billing/stripe";
import { MEMBERSHIP_COPY } from "../src/membership-copy";
const { ROOT, manifest } = createRequire(import.meta.url)("../../../scripts/copy-clean/core.mjs");
const legal = () => manifest(ROOT).filter((i: {source:string}) => i.source === "apps/mobile/lib/legal.ts");

it("legal allowances match the real server caps and web prices", () => {
  const text = legal().filter((i:{key:string}) => i.key.startsWith("TERMS.")).map((i:{text:string}) => i.text).join("\n");
  const { free, member, trial } = ALLOWANCE_CAPS;
  expect(text).toContain(`${free.hunt} researched wishes and ${free.concierge} concierge messages a month`);
  for (const [number, kind] of [[member.hunt, "researched wishes"], [member.concierge, "concierge messages"], [member.retake, "photo retakes"]]) expect(text).toContain(`${number} ${kind} a month`);
  expect(free).toMatchObject({ pick: 1, retake: 0 }); expect(member.pick).toBe(1);
  expect(text).toContain(`${trial.hunt} researched wishes, ${trial.concierge} concierge messages and ${trial.retake} photo retakes for the trial`);
  expect(text).toContain(`${MEMBERSHIP_PRICES.trialDays} days`);
  expect(text).toContain(`$${(MEMBERSHIP_PRICES.monthlyUsdCents / 100).toFixed(2)} a month or $${(MEMBERSHIP_PRICES.annualUsdCents / 100).toFixed(2)} a year`);
  expect(BILLING_TERMS_VERSION).toBe("dandelist-membership-2026-11-28");
  const items = legal();
  for (const key of ["PRIVACY.0.body.0", "TERMS.0.body.0", "TERMS.5.body.0"]) {
    expect(items.find((i: {key:string}) => i.key === key)?.text).toContain("Knight AI+AV LLC");
  }
  expect(text).toContain("There is one trial per account; an account with a previous purchase cannot start this trial.");
  expect(text).toContain("the app shows when your next pick is available");
  expect(text).not.toMatch(/enforced by the server|the server shows the next daily reset in UTC/);
});
it("privacy discloses retained consent and account-scoped invitation events as the SQL implements them", () => {
  const consent = readFileSync(join(__dirname, "../sql/038_web_billing.sql"), "utf8"), invitations = readFileSync(join(__dirname, "../sql/041_upsell_events.sql"), "utf8");
  const text = legal().filter((i:{key:string}) => i.key.startsWith("PRIVACY.")).map((i:{text:string}) => i.text).join("\n");
  expect(consent).toContain("interval '3 years'"); expect(consent).toContain("before delete on users"); expect(consent).toContain("subject='sha256:'");
  expect(consent).toContain("sha256(convert_to('dandelist-consent:'||old.id::text,'UTF8'))");
  expect(text).toContain("at least 3 years"); expect(text).toContain("your account ID is replaced with a one-way hash of that ID"); expect(text).toContain("no automatic deletion");
  expect(text).not.toMatch(/SHA-256|a fixed Dandelist prefix/);
  expect(invitations).toContain("on delete cascade"); expect(invitations).not.toMatch(/delete from membership_upsell_events/i);
  expect(text).toContain("kept until you delete your account"); expect(text).toContain("income, comfort or savings");
});
it("request errors that the chat can display use plain words and stay in the outward manifest", () => {
  for (const key of ["conflict", "duplicate", "invalid"] as const) expect(MEMBERSHIP_COPY[key]).not.toMatch(/request ID|admitted|underscores|hyphens/i);
  const chat = readFileSync(join(__dirname, "../../mobile/components/home/chat-page.tsx"), "utf8"), dream = readFileSync(join(__dirname, "../../mobile/lib/dream.ts"), "utf8");
  expect(chat).toContain("return m;"); expect(dream).toContain("new Error(body?.error");
});
