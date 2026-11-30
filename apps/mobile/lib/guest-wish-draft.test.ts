import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGuestWishDraft, writeGuestWishDraft } from "./guest-wish-draft";

describe("unsubmitted first wish", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("restores the exact edit when the first question remounts", () => {
    writeGuestWishDraft("A blue desk lamp for reading");
    expect(readGuestWishDraft("Older choice")).toBe("A blue desk lamp for reading");
  });
  it("keeps an explicitly emptied field empty", () => {
    writeGuestWishDraft("");
    expect(readGuestWishDraft("Older choice")).toBe("");
  });
  it("forgets the draft after submission or account entry", () => {
    writeGuestWishDraft("Guest text");
    writeGuestWishDraft(null);
    expect(readGuestWishDraft("Saved choice")).toBe("Saved choice");
    expect(readGuestWishDraft("")).toBe("");
  });
  it("allows editing when tab storage cannot be used", () => {
    const denied = () => { throw new Error("Storage access denied"); };
    vi.stubGlobal("sessionStorage", { getItem: denied, setItem: denied, removeItem: denied });
    expect(() => writeGuestWishDraft("Guest text")).not.toThrow();
    expect(() => writeGuestWishDraft(null)).not.toThrow();
    expect(readGuestWishDraft("Saved choice")).toBe("Saved choice");
  });
});
