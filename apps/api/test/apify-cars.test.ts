import { describe, expect, it } from "vitest";
import { carActor, runActor } from "../src/dream/apify";
import type { CarCriteria } from "../src/dream/types";

// The item shape memo23/cars-scraper returned on 2026-12-09 for a Toyota Prius Prime (help report 9014931a: a US buyer's
// car search found nothing because the only car portal was mobile.de, the German market).
const ITEM = {
  source: "cars.com", listingId: "c37cd250-21af-44c1-854d-fa0321a1d6e1", stockType: "Used", title: "2021 Toyota Prius Prime XLE",
  year: 2021, make: "Toyota", model: "Prius Prime", trim: "XLE", price: 14304, mileage: 186525, exteriorColor: "white",
  dealerZip: "95661", url: "https://www.cars.com/vehicledetail/c37cd250-21af-44c1-854d-fa0321a1d6e1/",
  primaryThumbnail: "https://platform.cstatic-images.com/in/v2/0369d232-95ee-5c4b-94cf-5e71/photo.jpg", photoCount: 24,
};
const prius: CarCriteria = { kind: "car", make: "Toyota", model: "Prius Prime", trim: "", colour: "", condition: "any", maxPrice: 30000, currency: "USD", notes: "" } as CarCriteria;

function ctxCapturing(items: unknown[]) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const ctx = {
    apify: { token: "apify-secret-token", dailyUsd: 1, fetch: async (url: string, init?: RequestInit) => { sent.push({ url, body: JSON.parse(String(init?.body)) }); return Response.json(items); } },
    now: () => new Date("2026-12-09T03:00:00Z"),
    db: { query: async (sql: string) => (sql.startsWith("select") ? { rows: [{ spent: "0" }] } : { rows: [] }) },
    userId: "u1",
  } as never;
  return { ctx, sent };
}

describe("car portals by the buyer's market (help report 9014931a)", () => {
  it("uses cars.com for a buyer in the United States and mobile.de elsewhere", () => {
    expect(carActor("US").market).toBe("cars.com");
    expect(carActor("us").market).toBe("cars.com");
    expect(carActor("DE").market).toBe("mobile.de");
    expect(carActor(undefined).market).toBe("mobile.de");
  });

  it("asks cars.com for the make and model in its own slugs, with the budget", async () => {
    const { ctx, sent } = ctxCapturing([]);
    await runActor(ctx, carActor("US"), prius);
    expect(sent[0]!.url).toContain("/acts/memo23~cars-scraper/");
    expect(sent[0]!.body).toMatchObject({ make: "toyota", model: "prius_prime", stockType: "all", fetchDetails: false, priceMax: 30000 });
  });

  it("reads a cars.com listing: price, link, photo and the facts that matter", async () => {
    const { ctx } = ctxCapturing([ITEM]);
    const { listings } = await runActor(ctx, carActor("US"), prius);
    expect(listings).toHaveLength(1);
    const l = listings[0]!;
    expect(l).toMatchObject({ title: "2021 Toyota Prius Prime XLE", priceCents: 1_430_400, currency: "USD", url: ITEM.url, source: "cars.com", status: "verified" });
    expect(l.images).toEqual([{ url: ITEM.primaryThumbnail, source: "cars.com" }]);
    expect(l.facts).toEqual(expect.arrayContaining(["Used", "186,525 mi"]));
  });
});

describe("car market without a home country", () => {
  it("searches cars.com for a USD buyer who hasn't said where they live", () => {
    expect(carActor(undefined, "USD").id).toBe("memo23~cars-scraper");
    expect(carActor("", "usd").id).toBe("memo23~cars-scraper");
  });
  it("keeps mobile.de for other currencies, and a stated country always wins", () => {
    expect(carActor(undefined, "EUR").id).toBe("blackfalcondata~mobile-de-scraper");
    expect(carActor(undefined).id).toBe("blackfalcondata~mobile-de-scraper");
    expect(carActor("DE", "USD").id).toBe("blackfalcondata~mobile-de-scraper");
    expect(carActor("US", "EUR").id).toBe("memo23~cars-scraper");
  });
});
