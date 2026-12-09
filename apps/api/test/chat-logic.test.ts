import { describe, expect, it } from "vitest";
import { inColour, keepsOneSearch } from "../src/dream/agent";
import { priceIn, resultsPageTitle } from "../src/dream/hunt";
import type { Found } from "../src/dream/hunt";

// Help report 032f4455 (owner, 2026-12-09): "Lambo black" -> SVJ -> "It's gotta be black" -> "To expensive actually".
const car = (id: string, colour: string | null, price: number): Found => ({
  listing: {
    id, title: `2021 Lamborghini Aventador SVJ ${id}`, priceCents: price * 100, currency: "USD", url: `https://dealer.example/${id}`, source: "dealer.example",
    images: [], facts: ["Used", "4,215 mi", ...(colour ? [colour] : [])], status: "verified", checkedAt: "2026-12-09T10:00:00Z",
  },
  extra: {},
  score: 5,
});

describe("a colour they asked for decides the deck", () => {
  it("shows cards in that colour first, keeps ones that don't say, and drops other colours", () => {
    const out = inColour([car("purple", "Purple", 1_699_999), car("unsaid", null, 979_995), car("black", "Black", 1_153_589), car("grey", "Grey", 1_499_995)], [], "black");
    expect(out.map((f) => f.listing.id)).toEqual(["black", "unsaid"]);
  });

  it("brings back a card in that colour they already saw, once", () => {
    const earlier = [car("black-seen", "Black", 1_153_589), car("white-seen", "White", 1_601_190)];
    expect(inColour([car("gray-new", "Gray", 1_499_995)], earlier, "Black").map((f) => f.listing.id)).toEqual(["black-seen"]);
    expect(inColour([car("black-seen", "Black", 1_153_589)], earlier, "black").map((f) => f.listing.id)).toEqual(["black-seen"]);
  });

  it("treats grey and gray as one colour", () => {
    expect(inColour([car("a", "Grey", 1), car("b", "Gray", 2), car("c", "Black", 3)], [], "gray").map((f) => f.listing.id)).toEqual(["a", "b"]);
  });
});

describe("one search move per reply", () => {
  it("skips a refine of an older deck when the same reply starts a new search", () => {
    expect(keepsOneSearch(["search_cars", "refine"])).toEqual([true, false]);
    expect(keepsOneSearch(["refine", "search_homes"])).toEqual([false, true]);
    expect(keepsOneSearch(["refine"])).toEqual([true]);
    expect(keepsOneSearch(["search_cars", "search_cars", "price_item"])).toEqual([true, true, true]);
  });
});

describe("a search results page is never a listing", () => {
  it("reads 'Under $1600,000' as a cap, not a $1,600 price", () => {
    expect(priceIn("Used Lamborghini Aventador SVJ for Sale Under $1600,000 Near Me")).toBeNull();
    expect(priceIn("2021 Lamborghini Aventador SVJ - $1600,000")).toEqual({ price: 1_600_000, currency: "USD" });
    expect(priceIn("Villa from €2,500,000")).toBeNull();
    expect(priceIn("2022 Aventador SVJ Ultimae $1,153,589")).toEqual({ price: 1_153_589, currency: "USD" });
  });

  it("knows a results page title from a listing's", () => {
    for (const t of ["Used Lamborghini Aventador SVJ for Sale Under $1600,000 Near Me", "Lamborghini Aventador SVJ for sale near me", "142 Homes for Sale in Austin, TX", "Used Cars for Sale Under $20,000"]) {
      expect(resultsPageTitle(t)).toBe(true);
    }
    for (const t of ["2022 Lamborghini Aventador SVJ LP 780-4 Ultimae", "7200 Cordoba Dr, Austin, TX 78724", "Modern villa for sale in Sliema with pool"]) {
      expect(resultsPageTitle(t)).toBe(false);
    }
  });
});

describe("a car's names are each said once", () => {
  it("takes the trim and the make out of the model", async () => {
    const { carNames } = await import("../src/dream/agent");
    expect(carNames("Lamborghini", "Huracán SVJ", "SVJ")).toEqual({ make: "Lamborghini", model: "Huracán", trim: "SVJ" });
    expect(carNames("Lamborghini", "Lamborghini Aventador", "SVJ")).toEqual({ make: "Lamborghini", model: "Aventador", trim: "SVJ" });
    expect(carNames("Porsche", "911", "GT3 RS")).toEqual({ make: "Porsche", model: "911", trim: "GT3 RS" });
    expect(carNames("Ferrari", "SF90", "SF90")).toEqual({ make: "Ferrari", model: "SF90", trim: "SF90" });
  });
});

describe("accents never hide a car", () => {
  it("matches Huracán to a page that says Huracan, and asks cars.com for huracan", async () => {
    const { namesCar } = await import("../src/dream/hunt");
    const { carActor } = await import("../src/dream/apify");
    expect(namesCar("2021 Lamborghini Huracan EVO RWD", "Lamborghini", "Huracán")).toBe(true);
    expect(namesCar("2021 Lamborghini Huracán EVO", "Lamborghini", "Huracan")).toBe(true);
    const input = carActor("US").input({ kind: "car", make: "Lamborghini", model: "Huracán", trim: "", colour: "", condition: "any", maxPrice: null, currency: "USD", notes: "" }) as { make: string; model: string };
    expect(input).toMatchObject({ make: "lamborghini", model: "huracan" });
    expect((carActor("US").input({ kind: "car", make: "Citroën", model: "C5", trim: "", colour: "", condition: "any", maxPrice: null, currency: "USD", notes: "" }) as { make: string }).make).toBe("citroen");
  });
});

describe("a trim they asked for", () => {
  it("keeps only cards that name it, and says so when none do", async () => {
    const { namesTrim } = await import("../src/dream/hunt");
    expect(namesTrim("2019 Lamborghini Aventador SVJ Roadster", "SVJ")).toBe(true);
    expect(namesTrim("2015 Lamborghini Aventador LP700-4", "SVJ")).toBe(false);
    expect(namesTrim("2023 Porsche 911 GT3 RS", "GT3 RS")).toBe(true);
    expect(namesTrim("2023 Porsche 911 GT3", "GT3 RS")).toBe(false);
    expect(namesTrim("Anything at all", "S")).toBe(true);
  });
});
