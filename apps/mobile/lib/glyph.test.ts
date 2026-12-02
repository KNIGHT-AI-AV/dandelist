import { describe, expect, it } from "vitest";
import { savedGlyph } from "./glyph";

const wish = (name: string, details: Record<string, unknown> = {}) => ({ name, details }) as Parameters<typeof savedGlyph>[0];

describe("the stand-in behind a saved wish's photo (owner, 2026-12-02)", () => {
  it("is the wish's first letter for a priced wish, never an empty box", () => {
    expect(savedGlyph(wish("Rolex Sky-Dweller Jubilee gold green dial"), "$")).toBe("R");
    expect(savedGlyph(wish("2021 Aston Martin DB11"), "$")).toBe("2");
    expect(savedGlyph(wish("the Amalfi Coast"), "$")).toBe("A");
  });
});
