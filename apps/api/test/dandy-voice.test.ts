import { describe, expect, it } from "vitest";
import { toThem } from "../src/dream/agent";

// Production 2026-12-09: the first reply to "A 3 bedroom house in Austin, Texas" was the model's own plan, shown as Dandy.
const LEAK = "The person has described a home in Austin, Texas, with 3 bedrooms. The place is named, so I'll pass Austin with the country code US, and open the home builder with what they said.";

describe("Dandy speaks to the person, never about them", () => {
  it("drops planning sentences that narrate the person or the tool calls", () => {
    expect(toThem(LEAK)).toBe("");
    expect(toThem("The user wants a villa. Let me find you a villa in Bali.")).toBe("Let me find you a villa in Bali.");
    expect(toThem("They've asked for a used car, so I'll call search_cars with the make and model. Here's what I can find.")).toBe("Here's what I can find.");
  });
  it("keeps what is said to them", () => {
    for (const ok of [
      "The Prius Prime is a plug-in hybrid, so I'll look at both new and used examples for you.",
      "A lovely brief. I'm opening a home builder for Austin with three bedrooms.",
      "Your home in Austin is taking shape; tell me the style you love.",
    ]) expect(toThem(ok)).toBe(ok);
  });
});
