/** Part B must supply Copy Output receipts before membership is enabled. */
export const MEMBERSHIP_COPY_STATUS = "UNCLEANED";
export const MEMBERSHIP_COPY = {
  free: "Your free allowance is used up until the reset time.",
  member: "Your membership allowance is used up until the reset time.",
  pool: "The shared free AI allowance is used up until the reset time.",
  conflict: "This request could not be matched. Please try again.",
  duplicate: "This request is already being handled. Please wait a moment, then check again.",
  invalid: "This request could not be read. Please try again.",
  billingInvalid: "This billing request could not be read.",
  billingUnavailable: "Membership billing is unavailable right now.",
  billingMember: "Your account already has membership. Manage it with the platform that bills you.",
  billingBusy: "A checkout is already in progress. Please try again shortly.",
  billingCustomer: "Your account does not have web billing to manage.",
} as const;
