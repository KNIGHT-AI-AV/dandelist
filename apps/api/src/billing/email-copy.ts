/** Part B must supply Copy Output receipts. Transactional only. */
export const MEMBERSHIP_EMAIL_COPY_STATUS = "UNCLEANED";
export const MEMBERSHIP_EMAIL_COPY = {
  trial_ending: { subject: "Your Dandelist trial ends soon", body: (date: string) => `Your Dandelist trial ends on ${date}. Nothing will be charged. Your saved wishes stay, and the free plan resumes.` },
  trial_ended: { subject: "Your Dandelist trial has ended", body: (_date: string) => "Your Dandelist trial has ended. Nothing was charged. Your saved wishes stay, and your account now uses the free allowances. You can review your plan in Settings." },
  yearly_renewal: { subject: "Your yearly Dandelist membership renews soon", body: (date: string) => `Your yearly Dandelist membership is due to renew on ${date} at $59.99 USD for one year. You can review or cancel it through Manage membership in Settings before that date.` },
  price_change: { subject: "A change to your Dandelist membership price", body: (date: string, price: string) => `Your Dandelist membership price will change to ${price} on ${date}. You can review or cancel your membership through Manage membership in Settings before that date.` },
} as const;
export const MEMBERSHIP_PRICE_COPY = { monthly: "${amount} USD per month", yearly: "${amount} USD per year" } as const;
export const membershipPriceText = (cents: number, plan: "monthly" | "yearly") => MEMBERSHIP_PRICE_COPY[plan].replace("{amount}", (cents / 100).toFixed(2));
