import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression for the 42c7fea web crash: switching from the list page to Settings blanked the app with
// "Cannot read properties of undefined (reading 'next')", because useMembershipPage skipped usePathname whenever the
// page was hidden. Every hook must run on every render, whatever the page state.
const state = { shown: true as boolean | null, pathname: "/wishes", pathnameCalls: 0, shownCalls: 0 };

vi.mock("expo-router", () => ({
  usePathname: () => {
    state.pathnameCalls++;
    return state.pathname;
  },
}));
vi.mock("../../components/home/pager", () => ({
  usePageShown: () => {
    state.shownCalls++;
    return state.shown;
  },
}));

import { useMembershipPage } from "./use-surface";

describe("useMembershipPage hook order", () => {
  beforeEach(() => {
    state.shown = true;
    state.pathname = "/wishes";
    state.pathnameCalls = 0;
    state.shownCalls = 0;
  });

  it("calls both hooks on every render, whether the page is shown, hidden or not yet known", () => {
    for (const shown of [true, false, null, true, false]) {
      state.shown = shown;
      const before = { p: state.pathnameCalls, s: state.shownCalls };
      useMembershipPage("list");
      expect(state.shownCalls).toBe(before.s + 1);
      expect(state.pathnameCalls).toBe(before.p + 1);
    }
  });

  it("is true only when the page is shown on the home route", () => {
    expect(useMembershipPage("list")).toBe(true);
    state.shown = false;
    expect(useMembershipPage("list")).toBe(false);
    state.shown = null;
    expect(useMembershipPage("list")).toBe(false);
    state.shown = true;
    state.pathname = "/wishes/abc";
    expect(useMembershipPage("list")).toBe(false);
  });
});
