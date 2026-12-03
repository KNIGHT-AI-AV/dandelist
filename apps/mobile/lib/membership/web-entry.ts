const intentKey = "dandelist.web.membership-intent";
const lifetime = 30 * 60_000;

// A tab-local timestamp carries only a deliberate plan visit through email or full-page provider sign-in.
export function rememberMembershipEntry() {
  try { window.sessionStorage.setItem(intentKey, String(Date.now())); } catch { /* Regular sign-in still works. */ }
}

export function takeMembershipEntry(): boolean {
  try {
    const raw = window.sessionStorage.getItem(intentKey);
    window.sessionStorage.removeItem(intentKey);
    const age = Date.now() - Number(raw);
    return raw !== null && age >= 0 && age < lifetime;
  } catch {
    return false;
  }
}
