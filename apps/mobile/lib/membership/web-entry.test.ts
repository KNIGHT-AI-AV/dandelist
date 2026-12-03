import { afterEach, expect, it, vi } from "vitest";
import { rememberMembershipEntry, takeMembershipEntry } from "./web-entry";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockTab() {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", { sessionStorage: {
    setItem: (key: string, value: string) => entries.set(key, value),
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => entries.delete(key),
  } });
}

it("returns to membership only once after a deliberate sign-in attempt", () => {
  mockTab();
  expect(takeMembershipEntry()).toBe(false);
  rememberMembershipEntry();
  expect(takeMembershipEntry()).toBe(true);
  expect(takeMembershipEntry()).toBe(false);
});

it("expires a stale plan visit and tolerates blocked tab storage", () => {
  mockTab();
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  rememberMembershipEntry();
  now.mockReturnValue(1_000 + 30 * 60_000);
  expect(takeMembershipEntry()).toBe(false);
  vi.stubGlobal("window", { get sessionStorage() { throw new Error("Disabled"); } });
  expect(rememberMembershipEntry).not.toThrow();
  expect(takeMembershipEntry()).toBe(false);
});
