import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

// Image hosts resolve to a public documentation address, so no test touches real DNS.
vi.mock("node:dns/promises", async (importOriginal) => ({ ...(await importOriginal<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
import type { Draft, Meta, PriceOption } from "../src/agent/agent";
import { mergeFast } from "../src/agent/find";
import { wikimediaRendering } from "../src/agent/media";
import { checkPhoto, findPhoto, gradeOf, openversePhotos, photoTally, verifyPhoto, webPhotoUrls, wikipediaLeadPhotos, type FoundPhoto, type PhotoPlan, type PhotoVerdict } from "../src/agent/photos";
import { SpendLimitError } from "../src/spend-reservations";
import { imageResponse, jpegHeader, pngHeader } from "./images";

/**
 * Photos always come (owner, 2026-10-29): a photo check, a photo search the model plans with the wish's context, and a
 * retake that never offers a photo already shown.
 */

const BIG = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Leica_Q3.jpg";
const SMALL = "https://upload.wikimedia.org/wikipedia/commons/s/sm/Leica_Q3_small.jpg";
const MAP = "https://upload.wikimedia.org/wikipedia/commons/m/mp/Malta_location_map.jpg";
const GENERAL = "https://upload.wikimedia.org/wikipedia/commons/c/ca/Digital_camera.jpg";
const MAKER = "https://leica-camera.com/media/q3-front.jpg";

/** A web where these images open at these sizes; anything else is not an image. */
const imagesAt = (sizes: Record<string, [number, number]>, api?: (u: string) => Response | null) =>
  (async (input: string | URL) => {
    const u = String(input);
    const viaApi = api?.(u);
    if (viaApi) return viaApi;
    const size = sizes[u];
    return size ? imageResponse(jpegHeader(size[0], size[1]), "image/jpeg") : new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  }) as unknown as typeof fetch;

/** Wikipedia's API answering the lead photo of each article it knows, through a redirect and a normalised title. */
const wikipedia = (leads: Record<string, { source: string; width: number; height: number }>) => (u: string) => {
  if (!u.startsWith("https://en.wikipedia.org/w/api.php")) return null;
  const titles = (new URL(u).searchParams.get("titles") ?? "").split("|");
  const normalized = titles.filter((t) => t[0] !== t[0]!.toUpperCase()).map((t) => ({ from: t, to: t[0]!.toUpperCase() + t.slice(1) }));
  const redirects = titles.includes("Q3 (camera)") ? [{ from: "Q3 (camera)", to: "Leica Q3" }] : [];
  const pages: Record<string, unknown> = {};
  let i = 1;
  for (const [title, original] of Object.entries(leads)) pages[String(i++)] = { title, original };
  return Response.json({ query: { normalized, redirects, pages } });
};

const planMeta = (plan: object, calls: Record<string, unknown>[] = []): Meta => ({
  responses: async (body) => {
    calls.push(body);
    return { id: "r1", text: JSON.stringify(plan), citations: [], functionCalls: [], searchQueries: [], usage: { model: "muse-spark-1.3", inputTokens: 10, cachedInputTokens: 0, outputTokens: 10, searches: 0 }, costUsd: 0, raw: {} } as never;
  },
});

const leica = { title: "Leica Q3", kind: "buy" as const, summary: "A Leica Q3 camera." };

describe("the photo check", () => {
  it("passes a large photograph and says why anything else fails", async () => {
    const web = imagesAt({ [BIG]: [3000, 2000], [SMALL]: [320, 240], [MAP]: [2000, 2000] });
    expect(await checkPhoto(BIG, web)).toMatchObject({ ok: true, width: 3000, height: 2000, reasons: [] });
    expect((await checkPhoto(SMALL, web)).reasons).toEqual(["too small (320 x 240)"]);
    // A map is refused by its name, before anything is fetched.
    expect((await checkPhoto(MAP, web)).reasons).toEqual(["named like a logo, map, flag or diagram"]);
    expect((await checkPhoto("https://example.com/brand-logo.png", web)).ok).toBe(false);
    expect((await checkPhoto(BIG, web, { exclude: [`${BIG}?width=800`] })).reasons).toEqual(["already shown"]);
    expect((await checkPhoto("https://example.com/missing.jpg", web)).reasons).toEqual(["didn't open as an image"]);
    const strip = imagesAt({ "https://example.com/banner-wide.jpg": [3000, 600], "https://example.com/strip.jpg": [3000, 900] });
    expect((await checkPhoto("https://example.com/strip.jpg", strip)).reasons).toEqual(["a strip, not a photo"]);
  });

  it("refuses an animation even when it is large", async () => {
    const gif = (async () => new Response(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x03, 0x58, 0x02]), { status: 200, headers: { "content-type": "image/gif" } })) as unknown as typeof fetch;
    expect((await checkPhoto("https://example.com/spin.jpg", gif)).reasons).toContain("an animation, not a photo");
  });

  it("lets a large cut-out PNG through", async () => {
    const png = (async () => imageResponse(pngHeader(1600, 1600), "image/png")) as unknown as typeof fetch;
    expect(await checkPhoto("https://example.com/q3-cutout.png", png)).toMatchObject({ ok: true, alpha: true });
  });

  it("rejects a new address that redirects to the previously shown image", async () => {
    const alias = "https://example.com/q3-download.jpg";
    const fixture = imagesAt({ [BIG]: [3000, 2000] }, (url) => url === alias ? Response.redirect(BIG, 302) : null);
    expect(await checkPhoto(alias, fixture, { exclude: [BIG] })).toMatchObject({ ok: false, url: BIG, reasons: ["already shown"] });
  });

  it("sniffs a public redirect's bytes and only retries an unsupported range once", async () => {
    const alias = "https://shop.example/q3-download.jpg";
    const target = "https://shop.example/images/q3.bin";
    const calls: { url: string; range: string | null }[] = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      expect(init?.method ?? "GET").toBe("GET");
      expect(init?.redirect).toBe("manual");
      expect(headers.get("accept")).toContain("image/jpeg");
      const range = headers.get("range");
      calls.push({ url, range });
      if (url === alias) return new Response(null, { status: 302, headers: { location: "/images/q3.bin" } });
      if (range) return new Response(null, { status: 416 });
      return imageResponse(jpegHeader(1500, 1200), "application/octet-stream");
    }) as typeof fetch;
    expect(await checkPhoto(alias, fetcher, { retakeBy: Date.now() + 2_000 })).toMatchObject({ ok: true, url: target, width: 1500, height: 1200 });
    expect(calls.map(({ url, range }) => [url, range !== null])).toEqual([[alias, true], [target, true], [alias, false], [target, false]]);
  });

  it("does not retry blocks, parse interstitials as images, or follow unsafe redirects", async () => {
    const blocked = "https://shop.example/blocked.jpg";
    const interstitial = "https://shop.example/web-page.jpg";
    const unsafe = "https://shop.example/redirect.jpg";
    const transient = "https://shop.example/temporary.jpg";
    const web = vi.fn(async (input: string | URL) => {
      switch (String(input)) {
        case blocked: return new Response(null, { status: 403 });
        case interstitial: return new Response("<!doctype html><title>Sign in</title>", { headers: { "content-type": "image/jpeg" } });
        case unsafe: return Response.redirect("http://127.0.0.1/image.jpg", 302);
        case transient: return new Response(null, { status: 502 });
        default: throw new Error("Unexpected fetch");
      }
    });
    const fetcher = web as unknown as typeof fetch;
    const by = Date.now() + 2_000;
    expect((await checkPhoto(blocked, fetcher, { retakeBy: by })).reasons).toEqual(["image host blocked or rate limited the request"]);
    expect((await checkPhoto(interstitial, fetcher, { retakeBy: by })).reasons).toEqual(["image URL returned a web page"]);
    expect((await checkPhoto(unsafe, fetcher, { retakeBy: by })).reasons).toEqual(["unsafe or invalid image address or redirect"]);
    expect((await checkPhoto(transient, fetcher, { retakeBy: by })).reasons).toEqual(["image host HTTP 502"]);
    expect(web.mock.calls.map(([url]) => String(url))).toEqual([blocked, interstitial, unsafe, transient, transient]);
  });
});

describe("Wikipedia's lead photos", () => {
  it("keeps the order asked for, through redirects and normalised titles", async () => {
    const api = imagesAt({}, wikipedia({ "Digital camera": { source: GENERAL, width: 2000, height: 1500 }, "Leica Q3": { source: `${BIG}?utm_source=en.wikipedia.org`, width: 5184, height: 3456 } }));
    const leads = await wikipediaLeadPhotos(["Q3 (camera)", "digital camera"], api);
    expect(leads.map((l) => [l.title, l.url])).toEqual([
      ["Leica Q3", BIG],
      ["Digital camera", GENERAL],
    ]);
  });
});

/** A plan the photo search would get from the model for the Leica. */
const leicaPlan = (o: Partial<PhotoPlan> = {}): PhotoPlan => ({ identity: "Leica Q3 camera", lookalikes: ["Leica Q2 camera", "Leica M11 camera"], exact: true, official: "leica-camera.com", articles: ["Leica Q3"], commons: "", web: "Leica Q3 maker photo", kind: "product", ...o });
/** Looks that pass exactly the photos named, and record what they were asked. */
const passing = (good: string[], asked: string[] = []) => async (url: string) => {
  asked.push(url);
  const ok = good.includes(url);
  const fits = [ok ? "Leica Q3 camera" : "None of these, or can't tell"];
  return { seen: ok ? "Leica Q3" : "another camera", fits: [fits, fits], quality: "studio", clean: true, ok } as PhotoVerdict;
};

describe("the photo search (owner, 2026-10-29: 'Not any photo will do!!', 'right 99% of time')", () => {
  it("does not dispatch a web model call when its reserved response window is already gone", async () => {
    const calls: Record<string, unknown>[] = [];
    expect(await webPhotoUrls(planMeta(leicaPlan(), calls), "Leica Q3", leica, imagesAt({}), Date.now() + 3000)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("does not start paid vision when image preparation finishes after the photo deadline", async () => {
    let release!: () => void, checked!: () => void;
    const data = new Promise<void>(done => { release = done; });
    const completed = new Promise<void>(done => { checked = done; });
    const base = imagesAt({ [MAKER]: [2400, 1600] }, wikipedia({ "Leica Q3": { source: MAKER, width: 2400, height: 1600 } }));
    const fetcher = (async (input: any, init?: RequestInit) => {
      if (String(input) === MAKER && !new Headers(init?.headers).has("Range")) await data;
      return base(input, init);
    }) as typeof fetch;
    const calls: Record<string, unknown>[] = [];
    const found = await findPhoto(planMeta(leicaPlan(), calls), leica, { fetcher, webPhotos: async () => [], plan: Promise.resolve(leicaPlan()), by: Date.now() + 100,
      trace: t => { if (t.step === "checked") checked(); } });
    expect(found).toBeNull();
    release(); await completed;
    expect(calls).toHaveLength(0);
  });

  it("does not extend the original deadline while draining unresponsive vision calls", async () => {
    vi.useFakeTimers();
    try {
      const responses = vi.fn(() => new Promise<never>(() => undefined));
      const start = Date.now();
      const pending = findPhoto({ responses } as Meta, leica, { fetcher: imagesAt({ [BIG]: [2400, 1600] }, wikipedia(leads)), webPhotos: async () => [], plan: Promise.resolve(leicaPlan()), by: start + 100 });
      await vi.advanceTimersByTimeAsync(101);
      expect(await pending).toBeNull();
      expect(Date.now() - start).toBe(101); expect(responses).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  const leads = { "Leica Q3": { source: BIG, width: 5184, height: 3456 } };

  it("shows a photo only when the vision checks pass it, and no photo rather than a wrong one", async () => {
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600] }, wikipedia(leads));
    const webPhotos = vi.fn(async () => [MAKER]);
    const found = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: passing([BIG]) });
    expect(found).toMatchObject({ how: "wikipedia", image: { url: BIG, credit: "Wikipedia: Leica Q3" }, verdict: { ok: true } });
    expect(await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: passing([]) })).toBeNull();
  });

  // The photo eval (2026-11-03) showed a pink Birkin for a gold one with nothing to say it was a stand-in.
  it("marks a stand-in of the wish's broad form as similar, and never the very thing", async () => {
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600] }, wikipedia(leads));
    const webPhotos = vi.fn(async () => [MAKER]);
    const broadOnly = async (url: string) =>
      ({ seen: "Leica Q2", fits: [["Leica Q in any version"], ["Leica Q in any version"]], quality: "studio", clean: true, ok: false, exact: false, near: url === BIG }) as PhotoVerdict;
    const standIn = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: broadOnly });
    expect(standIn).toMatchObject({ image: { url: BIG, similar: true } });
    const exact = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: passing([BIG]) });
    expect(exact?.image.similar).toBeUndefined();
  });

  // Filming the demo (2026-11-03), a camera's, a city's and a breed's cards saved without a photo: no candidate was
  // looked at until the slowest source (the web search) answered, and then the time ran out mid-check.
  it("looks at the Wikipedia lead while a slow web search is still running, so a slow source can't leave the card bare", async () => {
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600] }, wikipedia(leads));
    const by = Date.now() + 1_500;
    const webPhotos = vi.fn(() => new Promise<string[]>((done) => setTimeout(() => done([MAKER]), 1_400)));
    const pass = passing([BIG]);
    const verify = (url: string, plan: PhotoPlan) => new Promise<PhotoVerdict>((done) => setTimeout(() => done(pass(url) as unknown as PhotoVerdict), 300));
    const found = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: verify as never, by });
    expect(found).toMatchObject({ how: "wikipedia", image: { url: BIG } });
  });

  // Re-filming the demo (2026-11-03), three retakes for a house with no photo yet ran out their 35 s with every photo
  // sized and none looked at (judged 0), waiting on the web search's page reads.
  it("looks at the Wikipedia lead early on a retake for a wish with no photo yet, since nothing turned down needs its looks first", async () => {
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600] }, wikipedia(leads));
    const by = Date.now() + 1_500;
    const webPhotos = vi.fn(() => new Promise<string[]>((done) => setTimeout(() => done([MAKER]), 1_400)));
    const pass = passing([BIG]);
    const verify = (url: string) => new Promise<PhotoVerdict>((done) => setTimeout(() => done(pass(url) as unknown as PhotoVerdict), 300));
    const found = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: verify as never, deep: true, by });
    expect(found).toMatchObject({ how: "wikipedia", image: { url: BIG } });
  });

  it("stops at an early Wikipedia photo of the very thing, as it did when that photo was in the first batch", async () => {
    const shots = Array.from({ length: 10 }, (_, i) => `https://shop.example/q2-${i}.jpg`);
    const web = imagesAt({ [BIG]: [5184, 3456], ...Object.fromEntries(shots.map((s) => [s, [2400, 1600] as [number, number]])) }, wikipedia(leads));
    const webPhotos = vi.fn(() => new Promise<string[]>((done) => setTimeout(() => done(shots), 50)));
    const asked: string[] = [];
    const found = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: passing([BIG], asked) });
    expect(found).toMatchObject({ how: "wikipedia", image: { url: BIG } });
    // The lead and three web photos: one batch's worth, not every web photo after the right one was found.
    expect(asked).toHaveLength(4);
  });

  it("keeps a Commons photo's credit when Wikipedia leads with the same file", async () => {
    const FILE = "https://upload.wikimedia.org/Lisbon_from_Graca.jpg";
    const commonsPage = { pageid: 1, title: "File:Lisbon_from_Graca.jpg", index: 1, categories: [{ title: "Category:Featured pictures on Wikimedia Commons" }], imageinfo: [{ width: 2400, height: 1600, mime: "image/jpeg", url: `${FILE}?utm_source=commons`, extmetadata: { Artist: { value: "Ana Lima" }, LicenseShortName: { value: "CC BY-SA 4.0" } } }] };
    const api = (u: string) => (u.startsWith("https://commons.wikimedia.org/w/api.php") ? Response.json({ query: { pages: { 1: commonsPage } } }) : wikipedia({ Lisbon: { source: FILE, width: 2400, height: 1600 } })(u));
    const web = imagesAt({ [FILE]: [2400, 1600] }, api);
    const plan = leicaPlan({ identity: "Lisbon", lookalikes: [], exact: false, official: "", articles: ["Lisbon"], commons: "Lisbon", web: "Lisbon view", kind: "place" });
    const asked: string[] = [];
    const found = await findPhoto(planMeta(plan), { title: "A week in Lisbon", kind: "visit", place: "Lisbon" }, { fetcher: web, webPhotos: async () => [], verify: passing([FILE], asked) });
    expect(found).toMatchObject({ how: "commons", image: { source: "commons.wikimedia.org", credit: "Ana Lima", license: "CC BY-SA 4.0" } });
    // Looked at once, though two sources offered it.
    expect(asked).toEqual([FILE]);
  });

  it("looks first, for a thing, at the page it was priced on and then the maker's photo, every time", async () => {
    const PAGE = "https://dealer.example/leica-q3";
    const SHOT = "https://dealer.example/img/leica-q3-front.jpg";
    const html = `<html><head><title>Leica Q3</title><meta property="og:image" content="${SHOT}"><script type="application/ld+json">{"@type":"Product","name":"Leica Q3","image":"${SHOT}","offers":{"price":"5995","priceCurrency":"USD"}}</script></head><body>Leica Q3</body></html>`;
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600], [SHOT]: [2000, 2000] }, (u) => (u === PAGE ? new Response(html, { headers: { "content-type": "text/html" } }) : wikipedia(leads)(u)));
    const webPhotos = vi.fn(async () => [MAKER]);
    const asked: string[] = [];
    const found = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, pages: [PAGE], verify: passing([SHOT, MAKER, BIG], asked) });
    // All three passed; the page's own photo wins by its place in the order.
    expect(found).toMatchObject({ how: "page", image: { url: SHOT } });
    expect([...asked].sort()).toEqual([SHOT, MAKER, BIG].sort());
    // The maker's photo when the page has none that passes; the web is searched on every hunt for a thing.
    const maker = await findPhoto(planMeta(leicaPlan()), leica, { fetcher: web, webPhotos, verify: passing([MAKER, BIG]) });
    expect(maker).toMatchObject({ how: "web", image: { url: MAKER, source: "leica-camera.com" } });
    expect(webPhotos).toHaveBeenCalledWith("Leica Q3 maker photo", leica, expect.objectContaining({ identity: "Leica Q3 camera" }));
  });

  it("starts a place with Commons and Wikipedia, with the web searched beside them for a venue's own photos", async () => {
    const lisbon = { title: "A week in Lisbon", kind: "visit" as const, place: "Lisbon" };
    const LISBON = "https://upload.wikimedia.org/wikipedia/commons/l/li/Lisbon_view.jpg";
    const web = imagesAt({ [LISBON]: [4000, 2600], [MAKER]: [2400, 1600] }, wikipedia({ Lisbon: { source: LISBON, width: 4000, height: 2600 } }));
    const webPhotos = vi.fn(async () => [MAKER]);
    const plan = leicaPlan({ identity: "Lisbon", exact: false, official: "", articles: ["Lisbon"], web: "Lisbon view", kind: "place" });
    // Both pass; for a place the encyclopedia's photo comes first.
    expect(await findPhoto(planMeta(plan), lisbon, { fetcher: web, webPhotos, verify: passing([LISBON, MAKER]) })).toMatchObject({ how: "wikipedia", kind: "place" });
    expect(webPhotos).toHaveBeenCalledOnce();
    // With nothing on Commons or Wikipedia, the web's photo stands.
    expect(await findPhoto(planMeta(plan), lisbon, { fetcher: web, webPhotos, verify: passing([MAKER]) })).toMatchObject({ how: "web" });
  });

  it("on a retake, looks at the photo turned down beside the search, and holds every new photo up against it", async () => {
    const calls: Record<string, unknown>[] = [];
    const web = imagesAt({ [BIG]: [5184, 3456], [MAKER]: [2400, 1600] }, wikipedia(leads));
    const asked: string[] = [];
    const lineUps: PhotoPlan[] = [];
    const looks = passing([MAKER], asked);
    const verify = async (url: string, plan: PhotoPlan) => (lineUps.push(plan), looks(url));
    const found = await findPhoto(planMeta(leicaPlan(), calls), leica, { fetcher: web, deep: true, exclude: [BIG], webPhotos: async () => [MAKER], verify });
    expect(asked[0]).toBe(BIG);
    expect(found?.image.url).toBe(MAKER);
    // The new photo's line-up leads with what the turned-down one showed.
    expect(lineUps.at(-1)!.lookalikes[0]).toBe("What the photo turned down showed: another camera");
    // The plan doesn't wait for those looks, and thinks low like every other call.
    const plan = calls.find((c) => (c.text as { format?: { name?: string } } | undefined)?.format?.name === "photo_plan")!;
    expect(plan.model).toBeUndefined();
    expect((plan.reasoning as { effort?: string }).effort).toBe("low");
  });

  it("prefers a 1080p cut-out to lower-resolution or opaque exact matches on a retake", async () => {
    const cutout = "https://leica-camera.com/media/q3-cutout.png";
    const opaque = "https://leica-camera.com/media/q3-alternate.jpg";
    const fixture = imagesAt({ [BIG]: [2000, 1500], [MAKER]: [900, 800], [opaque]: [1800, 1200] }, (url) => {
      if (url === cutout) return imageResponse(pngHeader(1440, 1080), "image/png");
      return wikipedia({})(url);
    });
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      fetcher: fixture,
      deep: true,
      exclude: [BIG],
      webPhotos: async () => [MAKER, opaque, cutout],
      verify: passing([BIG, MAKER, opaque, cutout]),
    });
    expect(found?.image).toMatchObject({ url: cutout, width: 1440, height: 1080 });
  });

  it("judges public photos before shopping settles and keeps looking after a full-resolution pass", async () => {
    const cutout = "https://merchant.example/photos/q3-cutout.png";
    const alternative = "https://merchant.example/photos/q3-profile.jpg";
    let scraped!: (urls: string[]) => void;
    const shoppingPhotos = new Promise<string[]>((resolve) => { scraped = resolve; });
    const web = imagesAt({ [BIG]: [2000, 1500], [MAKER]: [2000, 1500], [alternative]: [2000, 1500] }, (url) => {
      if (url === cutout) return imageResponse(pngHeader(1440, 1080), "application/octet-stream");
      return wikipedia({})(url);
    });
    const { seen, trace } = photoTally();
    const asked: string[] = [];
    const verify = passing([BIG, MAKER, alternative, cutout], asked);
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      deep: true, exclude: [BIG], by: Date.now() + 1_000, fetcher: web, webPhotos: async () => [MAKER], shoppingPhotos, trace,
      verify: async (url) => {
        if (url === MAKER) scraped([cutout, alternative]);
        return verify(url);
      },
    });
    expect(asked.slice(0, 2)).toEqual([BIG, MAKER]);
    expect(asked.slice(2).sort()).toEqual([cutout, alternative].sort());
    expect(found).toMatchObject({ how: "web", image: { url: cutout } });
    expect(seen.sources?.shopping).toBe(2);
    expect(seen.judged).toBe(3);
  });

  it("moves beyond invalid or duplicate candidates without spending the twelve new-photo checks", async () => {
    const missing = Array.from({ length: 17 }, (_, i) => `https://shop.example/missing-${i}.jpg`);
    const valid = Array.from({ length: 14 }, (_, i) => `https://merchant.example/q3-${i}.jpg`);
    const alias = "https://shop.example/alias.jpg";
    const web = imagesAt(Object.fromEntries(valid.map((url) => [url, [1600, 1200] as [number, number]])), (url) =>
      url === alias ? Response.redirect(valid[0]!, 302) : wikipedia({})(url));
    const asked: string[] = [];
    const { seen, trace } = photoTally();
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      deep: true, fetcher: web, webPhotos: async () => [...missing, valid[0]!, alias, ...valid.slice(1)], verify: passing(valid, asked), trace,
    });
    expect(found).not.toBeNull();
    expect(asked).toHaveLength(12);
    expect(new Set(asked).size).toBe(12);
    expect(seen.setAside).toMatchObject({ "image no longer available": 17, "duplicate image address": 1 });
  });

  it("uses a structured shopping thumbnail only as a verified fallback", async () => {
    const thumb = "https://merchant.example/q3-from-shopping.jpg";
    const tinyPublic = "https://shop.example/q3-web-320.jpg";
    const web = imagesAt({ [thumb]: [420, 329], [tinyPublic]: [420, 329], [MAKER]: [1500, 1200] }, wikipedia({}));
    const asked: string[] = [];
    const context = { deep: true, fetcher: web, webPhotos: async () => [tinyPublic], shoppingPhotos: Promise.resolve([thumb]) };
    expect(await findPhoto(planMeta(leicaPlan()), leica, { ...context, verify: passing([thumb], asked) }))
      .toMatchObject({ how: "web", grade: 5, image: { url: thumb, width: 420, height: 329 } });
    expect(asked).toEqual([thumb]);
    expect(await findPhoto(planMeta(leicaPlan()), leica, { ...context, verify: async () => ({ seen: "similar", fits: [[], []], quality: "studio", clean: true, ok: false, exact: false, near: true }) })).toBeNull();
    expect(await findPhoto(planMeta(leicaPlan()), leica, { ...context, webPhotos: async () => [MAKER], verify: passing([thumb, MAKER]) }))
      .toMatchObject({ image: { url: MAKER } });
  });

  it("gives both real Retake looks sniffed image bytes and counts a failed full read", async () => {
    const unavailable = "https://shop.example/q3-session.jpg";
    const web = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === unavailable) {
        const range = new Headers(init?.headers).has("range");
        return range ? imageResponse(jpegHeader(1500, 1200), "image/jpeg") : new Response("<html>Sign in</html>");
      }
      if (url === MAKER) return imageResponse(jpegHeader(1500, 1200), "application/octet-stream");
      return wikipedia({})(url) ?? new Response(null, { status: 404 });
    }) as typeof fetch;
    const plan = leicaPlan({ lookalikes: [] });
    const calls: string[] = [];
    const meta: Meta = {
      responses: async (body) => {
        const input = body.input as { content: { text?: string; image_url?: string }[] }[];
        const content = input[0]!.content;
        calls.push(content[1]!.image_url!);
        const letter = content[0]!.text!.split("\n").find((line) => line.endsWith(plan.identity))!.charAt(0);
        return { text: JSON.stringify({ seen: plan.identity, fits: [letter], subject: true, quality: "studio", clean: true }) } as never;
      },
    };
    const { seen, trace } = photoTally();
    const found = await findPhoto(meta, leica, { deep: true, fetcher: web, plan: Promise.resolve(plan), webPhotos: async () => [unavailable, MAKER], trace });
    expect(found?.image.url).toBe(MAKER);
    expect(calls).toEqual(Array(2).fill(`data:image/jpeg;base64,${Buffer.from(jpegHeader(1500, 1200)).toString("base64")}`));
    expect(seen).toMatchObject({ sizedOk: 2, judged: 1, unjudged: 1, setAside: { "image URL returned a web page": 1 } });
  });

  it("uses structured shopping for deep Retake of an owned wish", async () => {
    const thumbnail = "https://merchant.example/q3-owned.jpg";
    const web = imagesAt({ [thumbnail]: [420, 329] }, wikipedia({}));
    const { seen, trace } = photoTally();
    const found = await findPhoto(planMeta(leicaPlan()), { ...leica, kind: "own" }, {
      deep: true, fetcher: web, webPhotos: async () => [], shoppingPhotos: Promise.resolve([thumbnail]), trace, verify: passing([thumbnail]),
    });
    expect(found).toMatchObject({ how: "web", grade: 5, image: { url: thumbnail } });
    expect(seen.sources?.shopping).toBe(1);
  });

  it("skips byte-identical Retake photos at different URLs before vision", async () => {
    const oldCopy = "https://shop.example/previous-photo-copy.jpg";
    const different = "https://shop.example/new-photo.jpg";
    const differentCopy = "https://other-shop.example/new-photo-copy.jpg";
    const header = jpegHeader(1500, 1200);
    const previous = Buffer.concat([header, Buffer.from("original photo bytes")]);
    const next = Buffer.concat([header, Buffer.from("different photo bytes")]);
    const data = new Map([[BIG, previous], [oldCopy, previous], [different, next], [differentCopy, next]]);
    const reads = new Map<string, number>();
    const web = (async (input: string | URL) => {
      const url = String(input);
      const bytes = data.get(url);
      if (!bytes) return wikipedia({})(url) ?? new Response(null, { status: 404 });
      reads.set(url, (reads.get(url) ?? 0) + 1);
      return imageResponse(bytes, "image/jpeg");
    }) as typeof fetch;
    const plan = leicaPlan({ lookalikes: [] });
    const calls: string[] = [];
    const meta: Meta = {
      responses: async (body) => {
        const input = body.input as { content: { text?: string; image_url?: string }[] }[];
        const content = input[0]!.content;
        calls.push(content[1]!.image_url!);
        const letter = content[0]!.text!.split("\n").find((line) => [plan.identity, leica.title].includes(line.slice(3)))!.charAt(0);
        return { text: JSON.stringify({ seen: plan.identity, fits: [letter], subject: true, quality: "studio", clean: true }) } as never;
      },
    };
    const { seen, trace } = photoTally();
    const found = await findPhoto(meta, leica, {
      deep: true, fetcher: web, exclude: [BIG], plan: Promise.resolve(plan), webPhotos: async () => [oldCopy, different, differentCopy], trace,
    });
    expect([different, differentCopy]).toContain(found?.image.url);
    expect(calls).toEqual([previous, previous, next, next].map((bytes) => `data:image/jpeg;base64,${bytes.toString("base64")}`));
    expect(seen).toMatchObject({ judged: 1, setAside: { "duplicate image content": 2 } });
    expect(Object.fromEntries(reads)).toEqual(Object.fromEntries([...data.keys()].map((url) => [url, 2])));
  });

  it("plans from the wish's own title when the model can't, and gives up with null when nothing passes", async () => {
    const broken: Meta = { responses: async () => ({ text: "not json", citations: [], functionCalls: [], searchQueries: [], raw: {} }) as never };
    const web = imagesAt({ [BIG]: [5184, 3456] }, wikipedia({ "Leica Q3": { source: BIG, width: 5184, height: 3456 } }));
    expect((await findPhoto(broken, leica, { fetcher: web, webPhotos: async () => [], verify: passing([BIG]) }))?.image.url).toBe(BIG);
    expect(await findPhoto(broken, { ...leica, title: "Nothing known" }, { fetcher: imagesAt({}, () => Response.json({ query: {} })), webPhotos: async () => [], verify: passing([]) })).toBeNull();
  });
});

/**
 * The 2026-12-03 QA Retake found a photo for 1 of 3 products: eight vision checks were refused by the retake's own run
 * allowance and logged as vision failures, Wikimedia rate-limited 22 image reads, and every LEGO shopping thumbnail fell
 * under the old 300 px floor though it was the very set.
 */
describe("a retake keeps going while a valid photo remains (2026-12-03 QA: 1 of 3)", () => {
  const card = "https://merchant.example/q3-card.jpg";
  const other = "https://merchant.example/q3-other.jpg";
  const thumb = "https://merchant.example/q3-shopping-thumb.jpg";

  it("retries a rate-limited image host once after a short Retry-After, and not after a long one", async () => {
    const brief = "https://shop.example/q3-rate-limited.jpg";
    const penalised = "https://shop.example/q3-penalised.jpg";
    let briefReads = 0;
    const web = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === brief) return ++briefReads === 1 ? new Response(null, { status: 429, headers: { "retry-after": "1" } }) : imageResponse(jpegHeader(1500, 1200), "image/jpeg");
      if (url === penalised) return new Response(null, { status: 429, headers: { "retry-after": "600" } });
      throw new Error("Unexpected fetch");
    });
    const fetcher = web as unknown as typeof fetch;
    const started = Date.now();
    expect(await checkPhoto(brief, fetcher, { retakeBy: Date.now() + 5_000 })).toMatchObject({ ok: true, width: 1500, height: 1200 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect((await checkPhoto(penalised, fetcher, { retakeBy: Date.now() + 5_000 })).reasons).toEqual(["image host blocked or rate limited the request"]);
    expect(web.mock.calls.map(([url]) => String(url))).toEqual([brief, brief, penalised]);
  });

  it("reads a rate-limited Wikimedia original through its 1280 px rendering, and knows the rendering is the same file", async () => {
    const original = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Leica_Q3_studio.jpg";
    const rendering = wikimediaRendering(original, 1280)!;
    const web = (async (input: string | URL) => String(input) === rendering
      ? imageResponse(jpegHeader(1280, 853), "image/jpeg")
      : new Response(null, { status: 429, headers: { "retry-after": "600" } })) as typeof fetch;
    const by = Date.now() + 5_000;
    expect(await checkPhoto(original, web, { retakeBy: by })).toMatchObject({ ok: true, url: rendering, width: 1280, height: 853 });
    expect((await checkPhoto(rendering, web, { retakeBy: by, exclude: [original] })).reasons).toEqual(["already shown"]);
    expect((await checkPhoto(original, web, { retakeBy: by, exclude: [rendering] })).reasons).toEqual(["already shown"]);
  });

  it("looks again at a photo the run's allowance refused once it frees, without spending a new-photo check on the refusal", async () => {
    const web = imagesAt({ [card]: [1600, 1200] }, wikipedia({}));
    const asked: string[] = [];
    const pass = passing([card], asked);
    let refusals = 0;
    const { seen, trace } = photoTally();
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      deep: true, fetcher: web, by: Date.now() + 8_000, webPhotos: async () => [card], trace,
      verify: async (url) => (refusals++ < 2 ? Promise.reject(new SpendLimitError("daily")) : pass(url)),
    });
    expect(found?.image.url).toBe(card);
    expect(asked).toEqual([card]);
    expect(seen).toMatchObject({ judged: 1, unjudged: 0, failures: { fetch: 0, vision: 0, budget: 0 } });
  });

  it("names a refused allowance, a failed vision call and a failed image read with separate codes", async () => {
    const refused = "https://merchant.example/q3-refused.jpg";
    const broken = "https://merchant.example/q3-vision-error.jpg";
    const blocked = "https://merchant.example/q3-blocked.jpg";
    const web = imagesAt({ [refused]: [1600, 1200], [broken]: [1600, 1200] }, (url) =>
      url === blocked ? new Response(null, { status: 403 }) : wikipedia({})(url));
    const { seen, trace } = photoTally();
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      deep: true, fetcher: web, by: Date.now() + 8_000, webPhotos: async () => [refused, broken, blocked], trace,
      verify: async (url) => Promise.reject(url === refused ? new SpendLimitError("daily") : new Error("provider 500")),
    });
    expect(found).toBeNull();
    expect(seen.failures).toEqual({ fetch: 1, vision: 1, budget: 1 });
    expect(seen.setAside).toMatchObject({ "vision allowance refused": 1, "vision check failed": 1, "image host blocked or rate limited the request": 1 });
  });

  it("falls back to another verified photo of the product when a vision check fails, never the failed or turned-down one", async () => {
    const web = imagesAt({ [BIG]: [5184, 3456], [card]: [1600, 1200], [other]: [1600, 1200] }, wikipedia({}));
    const asked: string[] = [];
    const pass = passing([BIG, other], asked);
    const found = await findPhoto(planMeta(leicaPlan()), leica, {
      deep: true, fetcher: web, exclude: [BIG], by: Date.now() + 8_000, webPhotos: async () => [card, other],
      verify: async (url) => (url === card ? (asked.push(url), Promise.reject(new Error("provider 500"))) : pass(url)),
    });
    expect(found?.image.url).toBe(other);
    expect(asked.filter((url) => url === card)).toHaveLength(2);
  });

  it("checks a shopping thumbnail only when no card-size photo passes", async () => {
    const web = imagesAt({ [card]: [1600, 1200], [thumb]: [300, 300] }, wikipedia({}));
    const context = { deep: true, fetcher: web, webPhotos: async () => [card], shoppingPhotos: Promise.resolve([thumb]) };
    const askedWhenCardPasses: string[] = [];
    expect(await findPhoto(planMeta(leicaPlan()), leica, { ...context, verify: passing([card, thumb], askedWhenCardPasses) }))
      .toMatchObject({ image: { url: card } });
    expect(askedWhenCardPasses).toEqual([card]);
    const askedWhenOnlyThumbPasses: string[] = [];
    expect(await findPhoto(planMeta(leicaPlan()), leica, { ...context, verify: passing([thumb], askedWhenOnlyThumbPasses) }))
      .toMatchObject({ grade: 5, image: { url: thumb } });
    expect(askedWhenOnlyThumbPasses).toEqual([card, thumb]);
  });

  it("shows the very set's verified shopping thumbnail under 300 px rather than no photo", async () => {
    const web = imagesAt({ [thumb]: [273, 267] }, wikipedia({}));
    expect(await findPhoto(planMeta(leicaPlan()), leica, { deep: true, fetcher: web, webPhotos: async () => [], shoppingPhotos: Promise.resolve([thumb]), verify: passing([thumb]) }))
      .toMatchObject({ grade: 5, image: { url: thumb, width: 273, height: 267 } });
  });

  it("keeps looking past a smaller near-copy of the photo turned down, but takes a larger one", async () => {
    // The QA Apple case: the same studio shot of a polishing cloth, 3141 px turned down, came back at 438 px.
    const cloth = (size: number, tone: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <rect width="100" height="100" fill="#fff"/><rect x="8" y="8" width="84" height="84" rx="9" fill="${tone}"/><circle cx="82" cy="80" r="4" fill="#bbb"/></svg>`)).jpeg().toBuffer();
    const watch = (size: number) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
      <rect width="100" height="100" fill="#fff"/><rect x="40" y="0" width="20" height="100" fill="#333"/><circle cx="50" cy="50" r="26" fill="#111"/><circle cx="50" cy="50" r="20" fill="#2a6"/></svg>`)).jpeg().toBuffer();
    const turnedDown = "https://shop.example/cloth-studio-2400.jpg";
    const smallerCopy = "https://shop.example/cloth-thumb-800.jpg";
    const largerCopy = "https://shop.example/cloth-studio-3000.jpg";
    const different = "https://shop.example/another-view-800.jpg";
    const files = new Map([[turnedDown, await cloth(2400, "#eee")], [smallerCopy, await cloth(800, "#e8e8e8")], [largerCopy, await cloth(3000, "#e6e6e6")], [different, await watch(800)]]);
    const web = (async (input: string | URL) => {
      const bytes = files.get(String(input));
      return bytes ? imageResponse(bytes, "image/jpeg") : wikipedia({})(String(input)) ?? new Response(null, { status: 404 });
    }) as typeof fetch;
    const plan = leicaPlan({ lookalikes: [] });
    const looked: string[] = [];
    const meta: Meta = {
      responses: async (body) => {
        const content = (body.input as { content: { text?: string; image_url?: string }[] }[])[0]!.content;
        looked.push([...files].find(([, bytes]) => content[1]!.image_url === `data:image/jpeg;base64,${bytes.toString("base64")}`)?.[0] ?? "?");
        const letter = content[0]!.text!.split("\n").find((line) => [plan.identity, leica.title].includes(line.slice(3)))!.charAt(0);
        return { text: JSON.stringify({ seen: plan.identity, fits: [letter], subject: true, quality: "studio", clean: true }) } as never;
      },
    };
    const { seen, trace } = photoTally();
    const found = await findPhoto(meta, leica, { deep: true, fetcher: web, exclude: [turnedDown], plan: Promise.resolve(plan), webPhotos: async () => [smallerCopy, different], trace });
    expect(found?.image.url).toBe(different);
    expect(looked).not.toContain(smallerCopy);
    expect(seen.setAside).toMatchObject({ "a smaller near-copy of the photo turned down": 1 });
    const larger = await findPhoto(meta, leica, { deep: true, fetcher: web, exclude: [turnedDown], plan: Promise.resolve(plan), webPhotos: async () => [largerCopy] });
    expect(larger?.image.url).toBe(largerCopy);
  });

  it("takes a public photo that fills a 232 pt wish card at 2x though it is under 600 px", async () => {
    const fills = "https://merchant.example/q3-640.jpg";
    const web = imagesAt({ [fills]: [640, 480] }, wikipedia({}));
    expect(await findPhoto(planMeta(leicaPlan()), leica, { deep: true, fetcher: web, webPhotos: async () => [fills], verify: passing([fills]) }))
      .toMatchObject({ image: { url: fills, width: 640, height: 480 } });
  });
});

describe("the two looks: a line-up, twice", () => {
  /** The line-up one look was shown: each option's letter and text, in order. */
  const lineUp = (body: Record<string, unknown>) =>
    String((body.input as { content: { text?: string }[] }[])[0]!.content[0]!.text)
      .split("\n")
      .slice(1)
      .map((line) => /^([A-F])\. (.*)$/.exec(line)!)
      .map((m) => ({ letter: m[1]!, text: m[2]! }));
  /**
   * A model that finds the photo fits what it is told in each look ("|" between options nothing visible tells apart;
   * the last option when none of them is in the line-up), rated as told.
   */
  const looker = (sees: string[], rating: { quality?: string; clean?: boolean; subject?: boolean } = {}, calls: Record<string, unknown>[] = []): Meta => ({
    responses: async (body) => {
      const n = calls.push(body) - 1;
      const options = lineUp(body);
      const seen = sees[n % sees.length]!;
      const fits = options.filter((o) => seen.split("|").includes(o.text)).map((o) => o.letter);
      return { id: "r", text: JSON.stringify({ seen, fits: fits.length ? fits : [options.at(-1)!.letter], subject: rating.subject ?? true, quality: rating.quality ?? "studio", clean: rating.clean ?? true }), citations: [], functionCalls: [], searchQueries: [], raw: {} } as never;
    },
  });
  const plan = { identity: "Rolex Sky-Dweller, mint green dial", exact: true, lookalikes: ["Rolex Oyster Perpetual 41, green dial", "Rolex Sky-Dweller, blue dial"] };
  const WISH = plan.identity;

  it("passes a photo only when both looks pick the wish, never told which option is wanted, thinking low", async () => {
    const calls: Record<string, unknown>[] = [];
    expect(await verifyPhoto(looker([WISH], {}, calls), BIG, plan)).toMatchObject({ ok: true, fits: [[WISH], [WISH]], quality: "studio" });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      // Every option, the wish among its lookalikes, with "none" last; the instructions never name the wish.
      expect(lineUp(c).map((o) => o.text).sort()).toEqual([...plan.lookalikes, WISH, "None of these, or can't tell"].sort());
      expect(lineUp(c).at(-1)!.text).toBe("None of these, or can't tell");
      expect(String(c.instructions)).not.toContain("Sky-Dweller");
      expect(JSON.stringify(c.input)).toContain(BIG);
      expect((c.reasoning as { effort?: string } | undefined)?.effort).toBe("low");
    }
    // The wish sits in a different place in each look.
    expect(lineUp(calls[0]!).findIndex((o) => o.text === WISH)).not.toBe(lineUp(calls[1]!).findIndex((o) => o.text === WISH));
  });

  it("turns down a lookalike, a photo neither look can place, and a photo the two looks disagree on", async () => {
    const op = "Rolex Oyster Perpetual 41, green dial";
    expect(await verifyPhoto(looker([op]), BIG, plan)).toMatchObject({ ok: false, fits: [[op], [op]] });
    expect((await verifyPhoto(looker(["a dive watch"]), BIG, plan)).fits).toEqual([["None of these, or can't tell"], ["None of these, or can't tell"]]);
    expect((await verifyPhoto(looker([WISH, "Rolex Sky-Dweller, blue dial"]), BIG, plan)).ok).toBe(false);
    // "None" beside the wish is no answer.
    expect((await verifyPhoto(looker([`${WISH}|None of these, or can't tell`]), BIG, plan)).ok).toBe(false);
  });

  it("keeps a photo when nothing visible tells the wish from a lookalike (a Leica Q2 and a Q3 face on)", async () => {
    const same = `${WISH}|Rolex Sky-Dweller, blue dial`;
    expect(await verifyPhoto(looker([same]), BIG, plan)).toMatchObject({ ok: true });
  });

  it("holds the broad form beside the wish, so the model in another colour can stand in (owner, 2026-10-30)", async () => {
    const pink = { identity: "Mercedes-Benz G-Class in pink", broad: "Mercedes-Benz G-Class in any colour", exact: true, lookalikes: ["Land Rover Defender 110"] };
    const calls: Record<string, unknown>[] = [];
    const silver = await verifyPhoto(looker([pink.broad], {}, calls), BIG, pink);
    // The broad form is one more unmarked option in each look.
    expect(lineUp(calls[0]!).map((o) => o.text).sort()).toEqual([pink.identity, pink.broad, ...pink.lookalikes, "None of these, or can't tell"].sort());
    expect(silver).toMatchObject({ ok: false, exact: false, near: true });
    expect(await verifyPhoto(looker([`${pink.identity}|${pink.broad}`]), BIG, pink)).toMatchObject({ ok: true, exact: true, near: true });
    expect(await verifyPhoto(looker(["Land Rover Defender 110"]), BIG, pink)).toMatchObject({ exact: false, near: false });
  });

  it("never passes a photo whose subject is something else: a portrait of the owner, the back of a card", async () => {
    expect(await verifyPhoto(looker([WISH], { subject: false }), BIG, plan)).toMatchObject({ ok: false, exact: false, near: false });
  });

  it("turns down an amateur snapshot or a crowded photo even when both looks pick the wish", async () => {
    expect((await verifyPhoto(looker([WISH], { quality: "amateur" }), BIG, plan)).ok).toBe(false);
    expect((await verifyPhoto(looker([WISH], { clean: false }), BIG, plan)).ok).toBe(false);
    expect(await verifyPhoto(looker([WISH], { quality: "editorial" }), BIG, plan)).toMatchObject({ ok: true, quality: "editorial" });
  });

  it("sends the model the photo's bytes, read by our server, asking Wikimedia for its 1280 px rendering first", async () => {
    const RENDERED = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Leica_Q3.jpg/1280px-Leica_Q3.jpg";
    expect(wikimediaRendering(BIG, 1280)).toBe(RENDERED);
    expect(wikimediaRendering("https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Leica_Q3.jpg/3840px-Leica_Q3.jpg", 1280)).toBe(RENDERED);
    expect(wikimediaRendering(MAKER, 1280)).toBeNull();
    const asked: string[] = [];
    const sizes = imagesAt({ [RENDERED]: [1280, 853], [BIG]: [5184, 3456] });
    const web = (async (input: string | URL, init?: RequestInit) => (asked.push(String(input)), sizes(input, init))) as unknown as typeof fetch;
    const calls: Record<string, unknown>[] = [];
    expect((await verifyPhoto(looker([WISH], {}, calls), BIG, plan, { fetcher: web })).ok).toBe(true);
    expect(asked[0]).toBe(RENDERED);
    for (const c of calls) {
      expect(JSON.stringify(c.input)).toContain("data:image/jpeg;base64,");
      expect(JSON.stringify(c.input)).not.toContain(BIG);
    }
    // Without a rendering, the photo itself; with nothing readable, the address for the model to fetch.
    expect(await verifyPhoto(looker([WISH]), MAKER, plan, { fetcher: imagesAt({ [MAKER]: [2400, 1600] }) })).toMatchObject({ ok: true });
    const fallback: Record<string, unknown>[] = [];
    await verifyPhoto(looker([WISH], {}, fallback), MAKER, plan, { fetcher: imagesAt({}) });
    expect(JSON.stringify(fallback[0]!.input)).toContain(MAKER);
  });
});

describe("a card always carries a photo", () => {
  const home: Draft = { title: "A sea-view villa in Malta", kind: "own", summary: "A villa with a pool.", specifics: [{ name: "location", value: "Malta" }], region: "MT", currency: "EUR", unknowns: [] };
  const option = (o: Partial<PriceOption> = {}): PriceOption =>
    ({ label: "Villa", seller: "Agency", url: "https://agency.example/villa", upfrontCents: 195_000_000, recurring: [], status: "estimate", statusLabel: "Estimate", evidence: "", confidence: "medium", checkedAt: "2026-10-29T08:00:00Z", totals: { monthlyCents: 0, horizonCents: 195_000_000, spreadMonthlyCents: 0 }, ...o }) as PriceOption;
  const found: FoundPhoto = { image: { url: "https://upload.wikimedia.org/malta.jpg", width: 3840, height: 2560, source: "commons.wikimedia.org" }, kind: "place", how: "commons" };

  it("gives a home or a service the photo search's pick when nothing else has a photo", () => {
    const merged = mergeFast(home, { options: [option()], explanation: "", note: "", horizonYears: 5 }, null, null, found);
    expect(merged.options[0]).toMatchObject({ imageUrl: found.image.url, media: { kind: "place", images: [found.image] } });
  });

  it("keeps an option's own photo, and the fast card's or the stand-in before the search's", () => {
    const own = mergeFast(home, { options: [option({ imageUrl: "https://agency.example/villa.jpg" })], explanation: "", note: "", horizonYears: 5 }, null, null, found);
    expect(own.options[0]!.imageUrl).toBe("https://agency.example/villa.jpg");
    const watch: Draft = { ...home, title: "A Rolex Submariner", kind: "buy" };
    const stand = { url: "https://archive.example/sub.jpg", source: "archive" };
    expect(mergeFast(watch, { options: [option()], explanation: "", note: "", horizonYears: 5 }, null, stand, found).options[0]!.imageUrl).toBe(stand.url);
  });
});

describe("a photo for anything anyone wishes for (owner, 2026-10-30: 'it needs to work for literally anything')", () => {
  const verdict = (o: Partial<PhotoVerdict>): PhotoVerdict => ({ seen: "", fits: [], quality: "editorial", clean: true, ok: false, ...o });

  it("grades the very thing above its broad form, and a small photo below both", () => {
    expect(gradeOf(verdict({ ok: true, exact: true, near: true, quality: "studio" }), 1200)).toBe(1);
    // The very thing, but a snapshot, or 500 px: still shown, below a well-taken one.
    expect(gradeOf(verdict({ exact: true, near: true, quality: "amateur" }), 1200)).toBe(2);
    expect(gradeOf(verdict({ ok: true, exact: true, near: true }), 500)).toBe(2);
    expect(gradeOf(verdict({ near: true }), 1200)).toBe(3);
    expect(gradeOf(verdict({ near: true, quality: "amateur" }), 1200)).toBe(4);
    expect(gradeOf(verdict({ ok: true, exact: true, near: true }), 260)).toBe(5);
    // The wrong thing never shows, however well taken.
    expect(gradeOf(verdict({ quality: "studio" }), 3000)).toBe(0);
  });

  const SILVER = "https://upload.wikimedia.org/wikipedia/commons/g/gc/G-Class_silver.jpg";
  const PINK = "https://dealer.example/img/pink-g63.jpg";
  const BOX = "https://upload.wikimedia.org/wikipedia/en/s/se/Stadium_Events_box.jpg";
  const gClass = { title: "Mercedes-Benz G-Class", kind: "own" as const, summary: "The wish is for a pink Mercedes-Benz G-Class." };
  const pinkPlan = leicaPlan({ identity: "Mercedes-Benz G-Class in pink", broad: "Mercedes-Benz G-Class in any colour", articles: ["Mercedes-Benz G-Class"], web: "pink G-Class", kind: "vehicle" });
  const looks = (grades: Record<string, Partial<PhotoVerdict>>) => async (url: string) => verdict(grades[url] ?? {});

  it("shows the model in another colour when no photo of the colour asked for passes, and the colour when one does", async () => {
    const web = imagesAt({ [SILVER]: [3000, 2000], [PINK]: [1600, 1000] }, wikipedia({ "Mercedes-Benz G-Class": { source: SILVER, width: 3000, height: 2000 } }));
    const silverOnly = await findPhoto(planMeta(pinkPlan), gClass, { fetcher: web, webPhotos: async () => [], verify: looks({ [SILVER]: { near: true } }) });
    expect(silverOnly).toMatchObject({ how: "wikipedia", grade: 3, image: { url: SILVER } });
    const both = await findPhoto(planMeta(pinkPlan), gClass, { fetcher: web, webPhotos: async () => [PINK], verify: looks({ [SILVER]: { near: true }, [PINK]: { ok: true, exact: true, near: true } }) });
    expect(both).toMatchObject({ how: "web", grade: 1, image: { url: PINK } });
  });

  it("shows a game's small box art only when nothing larger passes", async () => {
    const plan = leicaPlan({ identity: "Stadium Events for the NES, sealed", broad: "the Stadium Events NES game, its box or cartridge", articles: ["Stadium Events"], web: "Stadium Events box" });
    const game = { title: "Stadium Events", kind: "buy" as const };
    const web = imagesAt({ [BOX]: [260, 375], [MAKER]: [2400, 1600] }, wikipedia({ "Stadium Events": { source: BOX, width: 260, height: 375 } }));
    expect(await findPhoto(planMeta(plan), game, { fetcher: web, webPhotos: async () => [], verify: looks({ [BOX]: { near: true } }) })).toMatchObject({ grade: 5, image: { url: BOX } });
    expect(await findPhoto(planMeta(plan), game, { fetcher: web, webPhotos: async () => [MAKER], verify: looks({ [BOX]: { near: true }, [MAKER]: { near: true } }) })).toMatchObject({ grade: 3, image: { url: MAKER } });
  });

  it("reads Openverse's openly licensed photos with their credit, and gives nothing when it is down", async () => {
    const api = (async (input: string | URL) => {
      const u = new URL(String(input));
      expect(u.origin + u.pathname).toBe("https://api.openverse.org/v1/images/");
      expect(u.searchParams.get("q")).toBe("tiny house");
      return Response.json({
        results: [
          { url: "https://live.staticflickr.com/1/tiny.jpg", title: "Tiny house", creator: "Ann", license: "by", license_version: "2.0", source: "flickr", foreign_landing_url: "https://flickr.com/p/1", width: 2048, height: 1365 },
          { url: "https://live.staticflickr.com/2/thumb.jpg", width: 240, height: 160 },
          { url: "http://insecure.example/a.jpg" },
        ],
      });
    }) as unknown as typeof fetch;
    expect(await openversePhotos("tiny house", api)).toEqual([{ url: "https://live.staticflickr.com/1/tiny.jpg", title: "Tiny house", credit: "Ann", license: "CC BY 2.0", page: "https://flickr.com/p/1" }]);
    const down = (async () => new Response("<html>Server Error (500)</html>", { status: 500 })) as unknown as typeof fetch;
    expect(await openversePhotos("tiny house", down)).toEqual([]);
  });
});
