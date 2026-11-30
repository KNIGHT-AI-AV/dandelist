import { describe, expect, it } from "vitest";
import { handOffManualWish, takeManualWish } from "./manual-wish-handoff";

describe("manual wish from paused research", () => {
  it("passes the original short wish once to the same sign-in", () => {
    const text = "A small pottery wheel for the spare room";
    expect(handOffManualWish({ signIn: 5, text })).toEqual({
      pathname: "/wishes/manual",
      params: { fromResearch: "1" },
    });
    expect(takeManualWish(5)).toEqual({ name: text, note: "" });
    expect(takeManualWish(5)).toBeUndefined();
  });

  it("discards a draft on an intervening sign-in", () => {
    handOffManualWish({ signIn: 8, text: "A trip to Lisbon" });
    expect(takeManualWish(10)).toBeUndefined();
    expect(takeManualWish(8)).toBeUndefined();
  });

  it("keeps all the original detail in the note when the text needs a shorter title", () => {
    const text = `${"A".repeat(199)}🙂\nwith an extra shelf`;
    handOffManualWish({ signIn: 12, text });
    expect(takeManualWish(12)).toEqual({ name: "A".repeat(199), note: text });
  });
});
