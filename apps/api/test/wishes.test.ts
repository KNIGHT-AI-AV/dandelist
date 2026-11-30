import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { accepted } from "./consent-helper";
import { createApp } from "../src/app";
import { migrate, type Db } from "../src/db";
import { UNSPLASH_IMAGE } from "./unsplash";

let db: Db;
let mail: { to: string; code: string }[];
let clock: Date;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  const pg = new PGlite();
  db = { query: (t, p) => pg.query(t, p) as never, exec: (s) => pg.exec(s) };
  await migrate(db);
  mail = [];
  clock = new Date("2026-10-27T12:00:00Z");
  app = createApp({
    db,
    mailer: { sendCode: async (to, code) => void mail.push({ to, code }) },
    jwtSecret: "test-secret-that-is-at-least-32-chars-long",
    codePepper: "test-pepper-16-chars",
    judge: { email: "judge@dandelist.com", code: "424242" },
    now: () => clock,
    webOrigins: ["http://localhost:8081"],
  });
});

const call = (method: string, path: string, token: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signIn(email: string) {
  await app.request("/auth/email/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
  const res = await app.request("/auth/email/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, code: mail.at(-1)!.code }) });
  return accepted(app, ((await res.json()) as { accessToken: string }).accessToken);
}

const gym = { name: "Gym membership", kind: "do", upfrontCents: 5000, recurring: [{ amountCents: 4000, period: "month", label: "membership" }] };

describe("wishes", () => {
  it("adds, lists, changes and removes a wish", async () => {
    const t = await signIn("ada@example.com");
    const created = await call("POST", "/wishes", t, gym);
    expect(created.status).toBe(201);
    const { wish } = (await created.json()) as { wish: { id: string; tier: string; recurring: unknown[]; upfrontCents: number } };
    expect(wish).toMatchObject({ tier: "nice", upfrontCents: 5000, recurring: [{ amountCents: 4000, period: "month" }] });

    const list = (await (await call("GET", "/wishes", t)).json()) as { wishes: { id: string }[] };
    expect(list.wishes.map((w) => w.id)).toEqual([wish.id]);

    clock = new Date(clock.getTime() + 60_000);
    const patched = await call("PATCH", `/wishes/${wish.id}`, t, { tier: "must", upfrontCents: 0 });
    expect(patched.status).toBe(200);
    const after = ((await patched.json()) as { wish: { tier: string; upfrontCents: number; updatedAt: string; name: string } }).wish;
    expect(after).toMatchObject({ tier: "must", upfrontCents: 0, name: "Gym membership", updatedAt: "2026-10-27T12:01:00.000Z" });

    expect((await call("DELETE", `/wishes/${wish.id}`, t)).status).toBe(204);
    expect(((await (await call("GET", "/wishes", t)).json()) as { wishes: unknown[] }).wishes).toEqual([]);
  });

  it("keeps each person's wishes private", async () => {
    const ada = await signIn("ada@example.com");
    const bo = await signIn("bo@example.com");
    const { wish } = (await (await call("POST", "/wishes", ada, gym)).json()) as { wish: { id: string } };

    expect(((await (await call("GET", "/wishes", bo)).json()) as { wishes: unknown[] }).wishes).toEqual([]);
    expect((await call("PATCH", `/wishes/${wish.id}`, bo, { name: "Mine now" })).status).toBe(404);
    expect((await call("DELETE", `/wishes/${wish.id}`, bo)).status).toBe(404);
    expect(((await (await call("GET", "/wishes", ada)).json()) as { wishes: { name: string }[] }).wishes[0]!.name).toBe("Gym membership");
  });

  it("edits only a current manually priced wish and preserves its note, detail and running costs", async () => {
    const ada = await signIn("ada@example.com");
    const bo = await signIn("bo@example.com");
    const details = { manualEntry: true, custom: "keep me" };
    const create = async (body: object) => {
      const res = await call("POST", "/wishes", ada, { ...gym, note: "For weekday visits.", details, ...body });
      expect(res.status).toBe(201);
      return ((await res.json()) as { wish: { id: string; upfrontCents: number } }).wish;
    };
    const wish = await create({});
    const edit = { manualEdit: { name: gym.name, upfrontCents: gym.upfrontCents }, name: "Climbing gym", upfrontCents: 0 };
    expect((await call("PATCH", `/wishes/${wish.id}`, bo, edit)).status).toBe(409);
    expect((await call("PATCH", `/wishes/${wish.id}`, ada, { ...edit, recurring: [] })).status).toBe(400);
    const result = await call("PATCH", `/wishes/${wish.id}`, ada, edit);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ wish: { name: "Climbing gym", upfrontCents: 0, note: "For weekday visits.", recurring: gym.recurring, details } });
    expect((await call("PATCH", `/wishes/${wish.id}`, ada, { ...edit, name: "Stale title" })).status).toBe(409);

    for (const ineligible of [
      { sellerUrl: "https://seller.example/membership" },
      { details: { ...details, agent: { runId: "researched" } } },
      { noPriceYet: true, upfrontCents: 0 },
      { details: {} },
    ]) {
      const other = await create(ineligible);
      const guarded = { ...edit, manualEdit: { name: gym.name, upfrontCents: other.upfrontCents }, upfrontCents: 7500 };
      expect((await call("PATCH", `/wishes/${other.id}`, ada, guarded)).status).toBe(409);
    }
  });

  it("sets the first manual upfront price and rejects a stale blank-price edit even when the first amount was zero", async () => {
    type WishResponse = { wish: { id: string; details: { noPriceYet?: true } } };
    const ada = await signIn("ada@example.com");
    const bo = await signIn("bo@example.com");
    const note = "Keep the same note.";
    const original = { ...gym, upfrontCents: 0, noPriceYet: true, note, details: { manualEntry: true } };
    const save = await call("POST", "/wishes", ada, original);
    expect(save.status).toBe(201);
    const { wish } = (await save.json()) as WishResponse;
    expect(wish.details.noPriceYet).toBe(true);
    const path = `/wishes/${wish.id}`;
    const oldGuard = { name: gym.name, upfrontCents: 0 };
    const unknownGuard = { ...oldGuard, noPriceYet: true };
    expect((await call("PATCH", path, ada, { manualEdit: oldGuard, upfrontCents: 0 })).status).toBe(409);
    expect((await call("PATCH", path, bo, { manualEdit: unknownGuard, upfrontCents: 0 })).status).toBe(409);
    expect((await call("PATCH", path, ada, { manualEdit: unknownGuard, name: "Rename only" })).status).toBe(400);

    const firstPrice = await call("PATCH", path, ada, { manualEdit: unknownGuard, upfrontCents: 0 });
    expect(firstPrice.status).toBe(200);
    const priced = (await firstPrice.json()) as WishResponse;
    expect(priced).toMatchObject({ wish: { id: wish.id, upfrontCents: 0, note, recurring: gym.recurring, details: { manualEntry: true } } });
    expect(priced.wish.details).not.toHaveProperty("noPriceYet");
    expect((await call("PATCH", path, ada, { manualEdit: unknownGuard, upfrontCents: 2500 })).status).toBe(409);
    expect(await (await call("GET", "/wishes", ada)).json()).toMatchObject({ wishes: [{ id: wish.id, upfrontCents: 0, note }] });
    expect((await call("PATCH", path, ada, { manualEdit: oldGuard, upfrontCents: 5400 })).status).toBe(200);

    for (const other of [
      { sellerUrl: "https://seller.example/membership" },
      { details: { manualEntry: true, agent: { runId: "researched" } } },
      { details: {} },
    ]) {
      const saved = await call("POST", "/wishes", ada, { ...original, ...other });
      expect(saved.status).toBe(201);
      const { wish: denied } = (await saved.json()) as WishResponse;
      expect(denied.details.noPriceYet).toBe(true);
      expect((await call("PATCH", `/wishes/${denied.id}`, ada, { manualEdit: unknownGuard, upfrontCents: 1500 })).status).toBe(409);
    }
  });

  it("rejects bad input", async () => {
    const t = await signIn("ada@example.com");
    expect((await call("POST", "/wishes", t, { ...gym, upfrontCents: 12.5 })).status).toBe(400);
    expect((await call("POST", "/wishes", t, { ...gym, upfrontCents: -1 })).status).toBe(400);
    expect((await call("POST", "/wishes", t, { ...gym, kind: "steal" })).status).toBe(400);
    expect((await call("POST", "/wishes", t, { ...gym, name: "   " })).status).toBe(400);
    expect((await call("PATCH", "/wishes/not-a-uuid", t, { name: "x" })).status).toBe(400);
    const { wish } = (await (await call("POST", "/wishes", t, gym)).json()) as { wish: { id: string } };
    expect((await call("PATCH", `/wishes/${wish.id}`, t, {})).status).toBe(400);
  });

  it("keeps what a wish no shop prices is worth: money's amount, and a priceless one's line at zero upfront", async () => {
    const t = await signIn("ada@example.com");
    const money = await call("POST", "/wishes", t, { name: "Money", kind: "buy", upfrontCents: 100_000_000, details: { worth: "money" } });
    expect(money.status).toBe(201);
    expect(((await money.json()) as { wish: unknown }).wish).toMatchObject({ upfrontCents: 100_000_000, details: { worth: "money" } });
    const love = await call("POST", "/wishes", t, { name: "Love", kind: "do", upfrontCents: 0, details: { worth: "priceless", line: "Free to give, impossible to buy." } });
    expect(((await love.json()) as { wish: unknown }).wish).toMatchObject({ upfrontCents: 0, details: { worth: "priceless", line: "Free to give, impossible to buy." } });
    expect((await call("POST", "/wishes", t, { name: "Love", kind: "do", details: { worth: "free" } })).status).toBe(400);
    expect((await call("POST", "/wishes", t, { name: "Love", kind: "do", details: { worth: "priceless", line: "x".repeat(121) } })).status).toBe(400);
  });

  it("keeps the person's own order: new wishes on top, a PUT /order puts the named ones first and the rest in place", async () => {
    const t = await signIn("ada@example.com");
    const add = async (name: string) => {
      clock = new Date(clock.getTime() + 1000);
      return ((await (await call("POST", "/wishes", t, { name, kind: "buy" })).json()) as { wish: { id: string } }).wish.id;
    };
    const [a, b, c, d] = [await add("A"), await add("B"), await add("C"), await add("D")];
    const order = async (token = t) => ((await (await call("GET", "/wishes", token)).json()) as { wishes: { id: string }[] }).wishes.map((w) => w.id);
    expect(await order()).toEqual([d, c, b, a]);
    const put = await call("PUT", "/wishes/order", t, { ids: [a, b] });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { wishes: { id: string }[] }).wishes.map((w) => w.id)).toEqual([a, b, d, c]);
    expect(await order()).toEqual([a, b, d, c]);
    const e = await add("E");
    expect(await order()).toEqual([e, a, b, d, c]);
    expect((await call("PUT", "/wishes/order", t, { ids: [c, e, a, b, d] })).status).toBe(200);
    expect(await order()).toEqual([c, e, a, b, d]);
    // Bad orders are refused, and a stranger's ids change nothing.
    for (const ids of [[], [a, a], ["not-a-uuid"]]) expect((await call("PUT", "/wishes/order", t, { ids })).status).toBe(400);
    expect((await call("PUT", "/wishes/order", "", { ids: [a] })).status).toBe(401);
    const bea = await signIn("bea@example.com");
    expect((await call("PUT", "/wishes/order", bea, { ids: [d, a] })).status).toBe(200);
    expect(await order()).toEqual([c, e, a, b, d]);
    expect(await order(bea)).toEqual([]);
  });

  it("saves an Unsplash photo's credit and gives it back, and refuses a credit linking anywhere else (#112 review)", async () => {
    const t = await signIn("ada@example.com");
    const media = (image: object) => ({ name: "Porsche 911 Carrera", kind: "buy", details: { agent: { media: { kind: "vehicle", images: [image] } } } });
    const saved = await call("POST", "/wishes", t, media(UNSPLASH_IMAGE));
    expect(saved.status).toBe(201);
    const { wish } = (await saved.json()) as { wish: { id: string } };
    const list = (await (await call("GET", "/wishes", t)).json()) as { wishes: { id: string; details: { agent: { media: { images: { author: unknown }[] } } } }[] };
    expect(list.wishes.find((w) => w.id === wish.id)!.details.agent.media.images[0]!.author).toEqual(UNSPLASH_IMAGE.author);
    const hostile = { ...UNSPLASH_IMAGE, author: { name: "noir.", url: "https://evil.example/@noirmedia?utm_source=dandelist&utm_medium=referral" } };
    expect((await call("POST", "/wishes", t, media(hostile))).status).toBe(400);
  });

  it("round-trips a Commons source page separately from Unsplash metadata and rejects hostile POST and PATCH pages", async () => {
    const t = await signIn("ada@example.com");
    const photo = { url: "https://api.dandelist.test/media/commons-fixture.jpg", source: "commons.wikimedia.org", sourcePage: "https://commons.wikimedia.org/wiki/File:Lisboa.jpg", credit: "Ana", license: "CC BY-SA 4.0" };
    const details = (image: object) => ({ agent: { media: { kind: "place", images: [image, UNSPLASH_IMAGE] } } });
    const created = await call("POST", "/wishes", t, { name: "Lisbon", kind: "visit", details: details(photo) });
    expect(created.status).toBe(201);
    const { wish } = (await created.json()) as { wish: { id: string } };
    const savedImages = async () => {
      const list = (await (await call("GET", "/wishes", t)).json()) as { wishes: { id: string; details: { agent: { media: { images: unknown[] } } } }[] };
      return list.wishes.find((w) => w.id === wish.id)!.details.agent.media.images;
    };
    expect(await savedImages()).toEqual([photo, UNSPLASH_IMAGE]);
    const changed = { ...photo, sourcePage: "https://commons.wikimedia.org/wiki/File%3ALisboa_%28Tejo%29.jpg" };
    expect((await call("PATCH", `/wishes/${wish.id}`, t, { details: details(changed) })).status).toBe(200);
    expect(await savedImages()).toEqual([changed, UNSPLASH_IMAGE]);

    for (const bad of [
      { ...photo, sourcePage: "javascript:alert(1)" },
      { ...photo, sourcePage: "https://evil.example/wiki/File:Lisboa.jpg" },
      { ...photo, sourcePage: "https://commons.wikimedia.org/wiki/User:Ana" },
      { ...photo, sourcePage: "https://commons.wikimedia.org/wiki/File:Lisboa.jpg?redirect=elsewhere" },
      { ...photo, source: "pexels.com" },
      { ...UNSPLASH_IMAGE, sourcePage: photo.sourcePage },
    ]) {
      expect((await call("POST", "/wishes", t, { name: "Invalid source page", kind: "visit", details: details(bad) })).status).toBe(400);
      expect((await call("PATCH", `/wishes/${wish.id}`, t, { details: details(bad) })).status).toBe(400);
    }
    expect(await savedImages()).toEqual([changed, UNSPLASH_IMAGE]);
  });

  it("needs a signed-in person", async () => {
    expect((await app.request("/wishes")).status).toBe(401);
  });

  it("goes when the account is deleted", async () => {
    const t = await signIn("ada@example.com");
    await call("POST", "/wishes", t, gym);
    expect((await call("DELETE", "/me", t)).status).toBe(204);
    expect((await db.query("select count(*) as n from wishes")).rows[0]).toEqual({ n: 0 });
  });
});

describe("wish links", () => {
  it("stores only web addresses for a wish's source and image", async () => {
    const { webLinksOnly } = await import("../src/wishes");
    expect(webLinksOnly({ agent: { url: "https://www.rolex.com/x", imageUrl: "https://media.rolex.com/a.jpg" } })).toBe(true);
    expect(webLinksOnly({ agent: { url: "" } })).toBe(true);
    expect(webLinksOnly({})).toBe(true);
    expect(webLinksOnly({ agent: { url: "javascript:alert(1)" } })).toBe(false);
    expect(webLinksOnly({ agent: { url: "intent://evil#Intent;end" } })).toBe(false);
    expect(webLinksOnly({ agent: { imageUrl: "file:///etc/passwd" } })).toBe(false);
  });
});
