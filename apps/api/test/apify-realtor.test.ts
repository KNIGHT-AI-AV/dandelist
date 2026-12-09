import { describe, expect, it } from "vitest";
import { areaFact, homeActor, realtor, runActor } from "../src/dream/apify";
import type { HomeCriteria } from "../src/dream/types";

// The item shape epctex/realtor-scraper returned on 2026-12-08 for the owner's Manhattan brief (DL-7): the price is a
// string under `price`, the place is under `location`, and there is no `listPrice` or `address`.
const ITEM = {
  inputSource: "Manhattan, New York", includeDetails: false, propertyId: "9870486387", price: "10000000",
  url: "https://www.realtor.com/realestateandhomes-detail/New-York_NY_10004_M98704-86387", permalink: "New-York_NY_10004_M98704-86387",
  status: "for_sale", beds: 4, baths: 6, sqft: 4000, type: "condos",
  photos: [{ href: "https://ap.rdcpix.com/1154670f6fd882de8e901cbe3abbe46dl-m787020169s.jpg" }],
  location: { city: "New York", county: "New York", state: "NY", postalCode: "10004", address: null },
};

const manhattan: HomeCriteria = {
  kind: "home", place: { country: "US", label: "Manhattan, New York", region: "NY", city: "New York" }, away: true,
  styles: ["loft", "luxury", "modern", "traditional"], features: ["pool", "gym", "garage", "lift"], avoid: [], bedrooms: 4,
  maxPrice: null, currency: "USD", notes: "black luxury high rise loft penthouse",
} as HomeCriteria;

function ctxCapturing(items: unknown[]) {
  const sent: Record<string, unknown>[] = [];
  const ctx = {
    apify: { token: "apify-secret-token", dailyUsd: 1, fetch: async (_url: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return Response.json(items); } },
    now: () => new Date("2026-12-08T05:00:00Z"),
    db: { query: async (sql: string) => (sql.startsWith("select") ? { rows: [{ spent: "0" }] } : { rows: [] }) },
    userId: "u1",
  } as never;
  return { ctx, sent };
}

describe("no realtor.com in the hunt (owner's pick, 2026-12-09)", () => {
  it("runs no portal actor for a US home: realtor.com's terms forbid scraping and the Free plan sent demo rows", () => {
    expect(homeActor(manhattan)).toBeUndefined();
    expect(homeActor({ ...manhattan, place: { country: "ES", label: "Madrid" } } as never)?.id).toMatch(/idealista/);
  });
});

describe("realtor.com listings (DL-7)", () => {
  it("reads the price, photos and place from the actor's own fields", async () => {
    const { ctx } = ctxCapturing([ITEM]);
    const { listings } = await runActor(ctx, realtor, manhattan);
    expect(listings).toHaveLength(1);
    const l = listings[0]!;
    expect(l.priceCents).toBe(1_000_000_000);
    expect(l.currency).toBe("USD");
    expect(l.url).toBe(ITEM.url);
    expect(l.images).toHaveLength(1);
    expect(l.region).toBe("New York, NY");
    expect(l.title).toMatch(/New York/);
    expect(l.facts).toEqual(expect.arrayContaining(["4 bedrooms", "6 bathrooms"]));
  });

  it("searches the named place and asks for apartments when the brief is a loft or penthouse", async () => {
    const { ctx, sent } = ctxCapturing([]);
    await runActor(ctx, realtor, manhattan);
    expect(sent[0]!.search).toBe("Manhattan, New York");
    expect(sent[0]!.type).toEqual(expect.arrayContaining(["condo", "coop"]));
    expect(sent[0]!.type).not.toContain("single-family-home");
  });

  it("still asks for houses when the brief is a house", async () => {
    const { ctx, sent } = ctxCapturing([]);
    const house = { ...manhattan, place: { country: "US", label: "Austin, Texas", region: "TX", city: "Austin" }, styles: ["modern"], notes: "modern house with a pool" } as HomeCriteria;
    await runActor(ctx, realtor, house);
    expect(sent[0]!.type).toContain("single-family-home");
  });
});

describe("portal runs on the Free-plan account (DL-7 review)", () => {
  const limits = (used: number) => Response.json({ data: { limits: { maxMonthlyUsageUsd: 5 }, current: { monthlyUsageUsd: used } } });
  function ctxWithLimits(used: number) {
    const calls: string[] = [];
    const ctx = {
      apify: { token: "apify-secret-token", dailyUsd: 1, keepMonthlyUsd: 2, fetch: async (url: string) => { calls.push(url); return url.endsWith("/users/me/limits") ? limits(used) : Response.json([ITEM]); } },
      now: () => new Date("2026-12-08T05:00:00Z"),
      db: { query: async (sql: string) => (sql.startsWith("select") ? { rows: [{ spent: "0" }] } : { rows: [] }) },
      userId: "u1",
    } as never;
    return { ctx, calls };
  }

  it("runs while the month's included credit leaves Santa and Retake their reserve", async () => {
    const { ctx, calls } = ctxWithLimits(1);
    const r = await runActor(ctx, realtor, manhattan);
    expect(r.listings).toHaveLength(1);
    expect(calls.filter((u) => u.includes("/acts/"))).toHaveLength(1);
  });

  it("skips the portal once running it would eat into that reserve", async () => {
    const { ctx, calls } = ctxWithLimits(2.99);
    const r = await runActor(ctx, realtor, manhattan);
    expect(r).toMatchObject({ listings: [], skipped: "cap" });
    expect(calls.filter((u) => u.includes("/acts/"))).toHaveLength(0);
  });

  it("skips the portal when the account's usage can't be read", async () => {
    const calls: string[] = [];
    const ctx = {
      apify: { token: "t", dailyUsd: 1, keepMonthlyUsd: 2, fetch: async (url: string) => { calls.push(url); return new Response("no", { status: 500 }); } },
      now: () => new Date("2026-12-08T05:00:00Z"),
      db: { query: async () => ({ rows: [{ spent: "0" }] }) }, userId: "u1",
    } as never;
    expect(await runActor(ctx, realtor, manhattan)).toMatchObject({ listings: [], skipped: "cap" });
    expect(calls.filter((u) => u.includes("/acts/"))).toHaveLength(0);
  });
});

describe("home size in the buyer's units (production 2026-12-09: a US buyer saw 235 m²)", () => {
  it("shows realtor.com sizes in square feet, as the listing gives them", async () => {
    const { ctx } = ctxCapturing([ITEM]);
    const { listings } = await runActor(ctx, realtor, manhattan);
    expect(listings[0]!.facts).toContain("4,000 sq ft");
    expect(listings[0]!.facts.some((f) => f.includes("m²"))).toBe(false);
  });
  it("shows square feet for a home in the US and square metres elsewhere", () => {
    expect(areaFact(235, "US")).toBe("2,530 sq ft");
    expect(areaFact(235, "us")).toBe("2,530 sq ft");
    expect(areaFact(420, "MT")).toBe("420 m²");
    expect(areaFact(420, undefined)).toBe("420 m²");
  });
});
