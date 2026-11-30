const KEY = "dandelist.welcome.unsent-wish";

// Unsubmitted guest text stays in this browser tab and never enters the account or AI request.
export function readGuestWishDraft(initial: string): string {
  try {
    return globalThis.sessionStorage?.getItem(KEY) ?? initial;
  } catch {
    return initial;
  }
}

export function writeGuestWishDraft(text: string | null): void {
  try {
    if (text === null) globalThis.sessionStorage?.removeItem(KEY);
    else globalThis.sessionStorage?.setItem(KEY, text);
  } catch {
    // The input still works in memory when browser storage is unavailable.
  }
}
