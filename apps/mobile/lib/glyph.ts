import type { Wish } from "./wishes";
import { INFINITY, worthOf } from "./worth";

/** The glyph for a wish with no photo (lux.tsx GlyphPanel): infinity, the currency's sign, or its own first letter. */
export function glyphFor(worth: "money" | "priceless" | "priced" | undefined, title: string, currencySymbol: string): string {
  if (worth === "priceless") return INFINITY;
  if (worth === "money") return currencySymbol;
  return (title.trim().replace(/^(a|an|the)\s+/i, "")[0] ?? "").toUpperCase() || INFINITY;
}

/**
 * The panel under a saved wish's photo: it shows while the photo loads and stays if the photo never comes (owner,
 * 2026-12-02: cards sat empty while a photo loaded, and the Sky-Dweller's dead photo link left an empty dark box).
 * Money and priceless wishes keep their sign; every other wish shows its first letter.
 */
export function savedGlyph(w: Pick<Wish, "name" | "details">, currencySymbol: string): string {
  return glyphFor(worthOf(w) ?? "priced", w.name, currencySymbol);
}
