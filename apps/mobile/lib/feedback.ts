/**
 * Button feedback (button patterns, MASTER God 2026-12-09): presses that can't land twice, a check when an action is
 * done, "Copied" that comes back, a shake that sits beside an error's words and a heart that pops when a save lands.
 * Motion only adds to words, and with reduce motion every step here is empty, so the state just changes.
 */

/** How long "Copied" stays before the label comes back. */
export const COPIED_MS = 1500;

export interface Step {
  to: number;
  ms: number;
}

/** The error shake in px: small and about 300 ms, ending where it began. None with reduce motion. */
export function shakeSteps(reduced: boolean): Step[] {
  if (reduced) return [];
  return [
    { to: -8, ms: 50 },
    { to: 8, ms: 50 },
    { to: -6, ms: 50 },
    { to: 6, ms: 50 },
    { to: -3, ms: 50 },
    { to: 0, ms: 50 },
  ];
}

/** The heart's pop as a scale: a quick swell, then back to its size. None with reduce motion. */
export function popSteps(reduced: boolean): Step[] {
  if (reduced) return [];
  return [
    { to: 1.32, ms: 120 },
    { to: 0.94, ms: 110 },
    { to: 1, ms: 120 },
  ];
}

/**
 * One press at a time (the double-submit lock behind every primary button, the membership purchase included). A press
 * gets through only when no earlier one is still running: running lasts while the caller says it is busy, or, for a
 * press that never turns busy, for `graceMs` after it. A press that ends busy (a failure, say) can be tried again at once.
 */
export function pressGuard(graceMs = 800, now: () => number = () => Date.now()) {
  let pressedAt: number | null = null;
  let sawBusy = false;
  return {
    tryPress(): boolean {
      if (pressedAt !== null && (sawBusy || now() - pressedAt < graceMs)) return false;
      pressedAt = now();
      sawBusy = false;
      return true;
    },
    busy(on: boolean) {
      if (pressedAt === null) return;
      if (on) sawBusy = true;
      else if (sawBusy) {
        pressedAt = null;
        sawBusy = false;
      }
    },
  };
}
