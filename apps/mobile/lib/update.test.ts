import { afterEach, describe, expect, it, vi } from "vitest";
import shipped from "../public/latest.json";
import { AWAY_MS, LAUNCH, buildNumber, channelOf, checkNow, fetchLatest, isRequired, offerFor, onManualOffer, parseLatest, promptDue, promptStep, promptWaits, versionName, webUpdater, type Get, type Latest, type Offer, type Prompt, type PromptEvent } from "./update";

const TESTFLIGHT = "https://testflight.apple.com/join/tuh4Jxkw";
const APK = "https://github.com/KNIGHT-AI-AV/dandelist/releases/download/android-29/dandelist-android-29.apk";
const APP_STORE = "https://apps.apple.com/app/id6827360772";
const PLAY = "https://play.google.com/store/apps/details?id=com.knightaiav.dandelist";
const LATEST: Latest = { ios: { store: null, preview: { build: 21, url: TESTFLIGHT } }, android: { store: null, preview: { build: 14, url: APK } }, web: { version: "b2c3" } };
const OFFER: Offer = { kind: "store", url: TESTFLIGHT, target: "ios:21" };
const run = (s: Prompt, ...events: PromptEvent[]) => events.reduce(promptStep, s);

describe("latest.json", () => {
  // The iOS entry is the build the public TestFlight link serves (the external group's newest approved build), never a
  // newer internal-only one: a tester on the link would be offered a build the link can't give them, on every visit.
  it("ships TestFlight build 53 (the public link's build) and APK build 29, with the web version left to the deploy", () => {
    expect(parseLatest(shipped)).toEqual({ ios: { store: null, preview: { build: 53, url: TESTFLIGHT } }, android: { store: null, preview: { build: 29, url: APK } }, web: null });
  });

  it("ships no store route: the release operator adds it once that store serves the build", () => {
    for (const os of ["ios", "android"] as const) expect((shipped as Record<string, Record<string, unknown>>)[os]).not.toHaveProperty("store");
  });

  it("keeps an entry only with a whole build and an https link", () => {
    const l = parseLatest({ ios: { build: "22", url: ` ${TESTFLIGHT} ` }, android: { build: 15.5, url: APK }, web: { version: " abc " } });
    expect(l).toEqual({ ios: { store: null, preview: { build: 22, url: TESTFLIGHT } }, android: { store: null, preview: null }, web: { version: "abc" } });
    for (const url of ["", "http://example.com/x.apk", "itms-beta://x", "javascript:alert(1)", "https://a b"]) {
      expect(parseLatest({ ios: { build: 22, url } })?.ios.preview).toBeNull();
    }
    expect(parseLatest({ android: { build: 0, url: APK } })?.android.preview).toBeNull();
  });

  it("reads anything that isn't an object as no answer", () => {
    for (const raw of [null, undefined, "x", 3, [], true]) expect(parseLatest(raw)).toBeNull();
  });

  it("reads build numbers from numbers and digit strings only", () => {
    expect([21, "21", " 7 ", 0, -1, 2.5, "21.1", "21a", "", null, Number.NaN].map(buildNumber)).toEqual([21, 21, 7, null, null, null, null, null, null, null, null]);
  });

  it("ships no minimum: nothing is required until the owner authorizes one", () => {
    for (const os of ["ios", "android"] as const) expect((shipped as Record<string, Record<string, unknown>>)[os]).not.toHaveProperty("minBuild");
  });

  it("keeps a version only when it is digits joined by dots, at most 20 characters", () => {
    expect(["1.4.0", " 1.4.0 ", "2", "12345678901234567890", "1.2.3.4"].map(versionName)).toEqual(["1.4.0", "1.4.0", "2", "12345678901234567890", "1.2.3.4"]);
    for (const bad of ["", " ", "1.4.0-beta", "v1.4", "1..4", ".1", "1.", "1 4", "1,4", "<b>1</b>", "123456789012345678901", "1.2.3.4.5.6.7.8.9.10.1", 140, null, undefined, {}]) {
      expect(versionName(bad)).toBeNull();
    }
    expect(parseLatest({ ios: { build: 54, version: "1.4.0", url: TESTFLIGHT } })?.ios.preview).toEqual({ build: 54, url: TESTFLIGHT, version: "1.4.0" });
  });

  it("drops an invalid version on its own and keeps the rest of the entry", () => {
    for (const version of ["1.4.0 beta", "javascript:1", "1".repeat(21), 1.4, ""]) {
      const ios = parseLatest({ ios: { build: 54, version, url: TESTFLIGHT } })?.ios.preview;
      expect(ios).toEqual({ build: 54, url: TESTFLIGHT });
      expect(ios).not.toHaveProperty("version");
    }
  });

  it("keeps a store route's minBuild only when it is a whole build no higher than the entry's own", () => {
    expect(parseLatest({ android: { store: { build: 30, minBuild: 25, url: PLAY } } })?.android.store).toEqual({ build: 30, url: PLAY, minBuild: 25 });
    expect(parseLatest({ android: { store: { build: 30, minBuild: "30", url: PLAY } } })?.android.store).toEqual({ build: 30, url: PLAY, minBuild: 30 });
    // Above the entry's build (its link could never meet it), not whole, not positive, or not a number: no minimum.
    for (const minBuild of [31, 0, -2, 2.5, "25a", "", null, true]) {
      const store = parseLatest({ android: { store: { build: 30, minBuild, url: PLAY } } })?.android.store;
      expect(store).toEqual({ build: 30, url: PLAY });
      expect(store).not.toHaveProperty("minBuild");
    }
  });

  it("never keeps a minBuild in a preview route, flat or nested", () => {
    expect(parseLatest({ android: { build: 30, minBuild: 25, url: APK } })?.android.preview).toEqual({ build: 30, url: APK });
    expect(parseLatest({ android: { preview: { build: 30, minBuild: 25, url: APK } } })?.android.preview).toEqual({ build: 30, url: APK });
  });
});

describe("which update to offer", () => {
  it("offers a phone a strictly higher build of its own platform, with that platform's link", () => {
    expect(offerFor({ platform: "ios", build: 20, channel: "preview" }, LATEST)).toEqual(OFFER);
    expect(offerFor({ platform: "android", build: 9, channel: "preview" }, LATEST)).toEqual({ kind: "store", url: APK, target: "android:14" });
  });

  it("never offers an equal or older build", () => {
    expect(offerFor({ platform: "ios", build: 21, channel: "preview" }, LATEST)).toBeNull();
    expect(offerFor({ platform: "ios", build: 30, channel: "preview" }, LATEST)).toBeNull();
    expect(offerFor({ platform: "android", build: 14, channel: "preview" }, LATEST)).toBeNull();
  });

  it("offers nothing on a platform without a link, or without an answer", () => {
    expect(offerFor({ platform: "ios", build: 1, channel: "preview" }, parseLatest({ ios: { build: 21, url: "" }, android: { build: 14, url: APK } }))).toBeNull();
    expect(offerFor({ platform: "android", build: 1, channel: "preview" }, null)).toBeNull();
  });

  it("offers the web a reload when the deployed version differs from the running bundle", () => {
    expect(offerFor({ platform: "web", version: "a1b2" }, LATEST)).toEqual({ kind: "reload", target: "web:b2c3" });
    expect(offerFor({ platform: "web", version: "b2c3" }, LATEST)).toBeNull();
    expect(offerFor({ platform: "web", version: "a1b2" }, { ...LATEST, web: null })).toBeNull();
  });

  it("doesn't offer the same reload twice in one tab", () => {
    expect(offerFor({ platform: "web", version: "a1b2" }, LATEST, "web:b2c3")).toBeNull();
    expect(offerFor({ platform: "web", version: "a1b2" }, { ...LATEST, web: { version: "c3d4" } }, "web:b2c3")).toEqual({ kind: "reload", target: "web:c3d4" });
  });

  it("names the version a phone is offered when latest.json gives a valid one, and only then", () => {
    const named = parseLatest({ ios: { build: 54, version: "1.4.0", url: TESTFLIGHT } });
    expect(offerFor({ platform: "ios", build: 53, channel: "preview" }, named)).toEqual({ kind: "store", url: TESTFLIGHT, target: "ios:54", version: "1.4.0" });
    expect(offerFor({ platform: "ios", build: 53, channel: "preview" }, parseLatest({ ios: { build: 54, url: TESTFLIGHT } }))).not.toHaveProperty("version");
    expect(offerFor({ platform: "ios", build: 53, channel: "preview" }, parseLatest({ ios: { build: 54, version: "1.4.0b", url: TESTFLIGHT } }))).toEqual({ kind: "store", url: TESTFLIGHT, target: "ios:54" });
    // The version never makes an equal or older build an offer.
    expect(offerFor({ platform: "ios", build: 54, channel: "preview" }, named)).toBeNull();
  });

  it("never names a version on the web's reload, whose version is a commit", () => {
    const offer = offerFor({ platform: "web", version: "a1b2" }, parseLatest({ ios: { build: 54, version: "1.4.0", url: TESTFLIGHT }, web: { version: "1.4.0" } }));
    expect(offer).toEqual({ kind: "reload", target: "web:1.4.0" });
    expect(offer).not.toHaveProperty("version");
    expect(isRequired(offer)).toBe(false);
  });

  it("requires the update only while a store build is below the store route's minBuild", () => {
    const min = parseLatest({ android: { store: { build: 30, minBuild: 25, url: PLAY } } });
    const below = offerFor({ platform: "android", build: 24, channel: "store" }, min);
    expect(below).toEqual({ kind: "store", url: PLAY, target: "android:30", required: true });
    expect(isRequired(below)).toBe(true);
    // Equal to the minimum, or above it: an ordinary offer with Later, exactly as without a minimum.
    for (const build of [25, 29]) {
      const offer = offerFor({ platform: "android", build, channel: "store" }, min);
      expect(offer).toEqual({ kind: "store", url: PLAY, target: "android:30" });
      expect(isRequired(offer)).toBe(false);
    }
    // Up to date: nothing at all.
    expect(offerFor({ platform: "android", build: 30, channel: "store" }, min)).toBeNull();
  });

  it("treats an invalid or absent minBuild exactly as today", () => {
    for (const minBuild of [31, 0, "x", 2.5, undefined]) {
      const offer = offerFor({ platform: "android", build: 9, channel: "store" }, parseLatest({ android: { store: { build: 30, minBuild, url: PLAY } } }));
      expect(offer).toEqual({ kind: "store", url: PLAY, target: "android:30" });
      expect(isRequired(offer)).toBe(false);
    }
  });

  it("never requires an update from a preview route, whatever minBuild it carries", () => {
    for (const android of [{ build: 30, minBuild: 25, url: APK }, { preview: { build: 30, minBuild: 25, url: APK } }]) {
      const offer = offerFor({ platform: "android", build: 9, channel: "preview" }, parseLatest({ android }));
      expect(offer).toEqual({ kind: "store", url: APK, target: "android:30" });
      expect(isRequired(offer)).toBe(false);
    }
  });
});

describe("store routing", () => {
  const store = (build: number, os: "ios" | "android" = "ios") => ({ platform: os, build, channel: "store" }) as const;

  it("reads only the build-time value \"preview\" as a preview; anything else, or nothing, is the store", () => {
    expect(channelOf("preview")).toBe("preview");
    for (const v of [undefined, null, "", "store", "Preview", " preview", "testflight", "apk", true, 1]) expect(channelOf(v)).toBe("store");
  });

  it("never offers a store build the preview route, however high its build", () => {
    expect(offerFor(store(20), parseLatest({ ios: { build: 99, url: TESTFLIGHT } }))).toBeNull();
    expect(offerFor(store(20, "android"), parseLatest({ android: { preview: { build: 99, url: APK } } }))).toBeNull();
    // A lower or equal store build beside a higher preview: still nothing.
    expect(offerFor(store(20), parseLatest({ ios: { build: 99, url: TESTFLIGHT, store: { build: 20, url: APP_STORE } } }))).toBeNull();
    // A running value with no channel at all counts as a store build.
    expect(offerFor({ platform: "ios", build: 20 } as unknown as Parameters<typeof offerFor>[0], parseLatest({ ios: { build: 99, url: TESTFLIGHT } }))).toBeNull();
  });

  it("offers a store build nothing while its store entry is absent, staged, a prerelease or unreadable", () => {
    for (const ios of [
      { build: 99, url: TESTFLIGHT },
      { build: 99, url: TESTFLIGHT, store: null },
      { store: { build: 21, url: APP_STORE, staged: true } },
      { store: { build: 21, url: APP_STORE, staged: "rollout" } },
      { store: { build: 21, url: APP_STORE, prerelease: true } },
      { store: { build: 21, version: "1.5.0-beta", url: APP_STORE } },
      { store: { build: "21a", url: APP_STORE } },
      { store: [21, APP_STORE] },
    ]) {
      expect(offerFor(store(20), parseLatest({ ios })), JSON.stringify(ios)).toBeNull();
    }
    expect(offerFor(store(20), null)).toBeNull();
  });

  it("offers a store build a higher store build at the official listing", () => {
    expect(offerFor(store(20), parseLatest({ ios: { build: 99, url: TESTFLIGHT, store: { build: 21, version: "1.4.0", url: APP_STORE } } }))).toEqual({ kind: "store", url: APP_STORE, target: "ios:21", version: "1.4.0" });
    expect(offerFor(store(9, "android"), parseLatest({ android: { build: 99, url: APK, store: { build: 12, url: PLAY, staged: false } } }))).toEqual({ kind: "store", url: PLAY, target: "android:12" });
  });

  it("rejects a store entry whose link isn't that platform's official listing", () => {
    for (const url of [TESTFLIGHT, APK, PLAY, "http://apps.apple.com/app/id1", "https://apps.apple.com.example.com/app", "https://apps.apple.com@example.com/app", "https://apps.apple.com:8443/app", "https://example.com/apps.apple.com", "itms-apps://apps.apple.com/app/id1"]) {
      expect(parseLatest({ ios: { store: { build: 21, url } } })?.ios.store, url).toBeNull();
      expect(offerFor(store(20), parseLatest({ ios: { store: { build: 21, url } } })), url).toBeNull();
    }
    for (const url of [APK, APP_STORE, "https://play.google.com.example.com/x", "http://play.google.com/store/apps/details?id=x"]) {
      expect(parseLatest({ android: { store: { build: 12, url } } })?.android.store, url).toBeNull();
    }
  });

  it.each([
    ["ios", "https://apps.apple.com/us/app/other/id123"],
    ["android", "https://play.google.com/apps/testing/com.knightaiav.dandelist"],
    ["android", PLAY + "&id=other.app"],
  ] as const)("keeps %s retail out of a non-Dandelist or enrollment destination", (os, url) => {
    const latest = parseLatest({ [os]: { store: { build: 21, minBuild: 20, url } } });
    expect(offerFor(store(19, os), latest)).toBeNull();
  });

  it("keeps a preview build exactly as today, from a flat or a nested preview, and never sends it to the store route", () => {
    const flat = parseLatest({ ios: { build: 21, url: TESTFLIGHT } });
    const nested = parseLatest({ ios: { preview: { build: 21, url: TESTFLIGHT }, store: { build: 30, url: APP_STORE } } });
    for (const latest of [flat, nested]) expect(offerFor({ platform: "ios", build: 20, channel: "preview" }, latest)).toEqual(OFFER);
    expect(offerFor({ platform: "ios", build: 21, channel: "preview" }, nested)).toBeNull();
    // Old builds read the flat fields, so a store route added beside them leaves those builds' preview untouched.
    expect(parseLatest({ ios: { build: 21, url: TESTFLIGHT, store: { build: 30, url: APP_STORE } } })?.ios).toEqual({ store: { build: 30, url: APP_STORE }, preview: { build: 21, url: TESTFLIGHT } });
  });
});

describe("never mid-task", () => {
  const calm = { display: null, inline: null, busy: false };

  it("lets the prompt show only when nothing else is going on", () => {
    expect(promptWaits(calm, [])).toBe(false);
  });

  it("waits while a membership sheet or the inline limit notice is on screen", () => {
    expect(promptWaits({ ...calm, display: { surface: "S8" } }, [])).toBe(true);
    expect(promptWaits({ ...calm, inline: { kind: "hunt", title: "Leica Q3" } }, [])).toBe(true);
  });

  it("waits while a purchase or checkout is under way", () => {
    expect(promptWaits({ ...calm, busy: true }, [])).toBe(true);
  });

  it("waits while a hunt or other agent work runs", () => {
    expect(promptWaits(calm, [{ id: "t1", text: "Checking the price of the Leica Q3", startedAt: 0 }])).toBe(true);
  });
});

describe("Later", () => {
  const t0 = 1_000_000;
  const offered = run(LAUNCH, { type: "checked", visit: 1, offer: OFFER });

  it("shows once the launch's check finds something newer, and closes for the rest of that launch", () => {
    expect(promptDue(LAUNCH)).toBe(false);
    expect(promptDue(offered)).toBe(true);
    const later = run(offered, { type: "answered" });
    expect(promptDue(later)).toBe(false);
    // A quick look at another app is the same visit: still closed, and no new check.
    const back = run(later, { type: "background", at: t0 }, { type: "active", at: t0 + AWAY_MS - 1 });
    expect(back.visit).toBe(1);
    expect(promptDue(back)).toBe(false);
  });

  it("asks again on the next launch", () => {
    const later = run(offered, { type: "answered" });
    expect(promptDue(later)).toBe(false);
    // A new launch starts from LAUNCH, whatever the last one answered.
    const next = run(LAUNCH, { type: "checked", visit: 1, offer: OFFER });
    expect(promptDue(next)).toBe(true);
  });

  it("asks again when the app comes back after thirty minutes away, once the new check answers", () => {
    const later = run(offered, { type: "answered" });
    const back = run(later, { type: "background", at: t0 }, { type: "active", at: t0 + AWAY_MS });
    expect(back.visit).toBe(2);
    expect(promptDue(back)).toBe(false);
    expect(promptDue(run(back, { type: "checked", visit: 2, offer: OFFER }))).toBe(true);
    // The update was installed meanwhile (or withdrawn): the new check finds nothing, so nothing shows.
    expect(promptDue(run(back, { type: "checked", visit: 2, offer: null }))).toBe(false);
  });

  it("counts time away from when the app left, not from repeated background events", () => {
    const s = run(offered, { type: "background", at: t0 }, { type: "background", at: t0 + AWAY_MS - 10 }, { type: "active", at: t0 + AWAY_MS });
    expect(s.visit).toBe(2);
  });

  it("ignores a check that answers after its visit ended", () => {
    const s = run(LAUNCH, { type: "background", at: t0 }, { type: "active", at: t0 + AWAY_MS }, { type: "checked", visit: 1, offer: OFFER });
    expect(s.offer).toBeNull();
    expect(promptDue(s)).toBe(false);
  });

  it("treats Update like Later for the rest of the visit", () => {
    expect(promptDue(run(offered, { type: "answered" }))).toBe(false);
  });

  it("keeps a required update due: no answer closes it, and it is there whenever the person comes back", () => {
    const REQUIRED: Offer = { ...OFFER, required: true };
    const s = run(LAUNCH, { type: "checked", visit: 1, offer: REQUIRED });
    expect(promptDue(s)).toBe(true);
    expect(promptDue(run(s, { type: "answered" }))).toBe(true);
    expect(promptDue(run(s, { type: "background", at: t0 }, { type: "active", at: t0 + 1000 }))).toBe(true);
    expect(promptDue(run(s, { type: "background", at: t0 }, { type: "active", at: t0 + AWAY_MS }, { type: "checked", visit: 2, offer: REQUIRED }))).toBe(true);
  });

  it("shows nothing when the check failed (offline) or answered after its visit ended", () => {
    expect(promptDue(run(LAUNCH, { type: "checked", visit: 1, offer: null }))).toBe(false);
    const stale = run(LAUNCH, { type: "background", at: t0 }, { type: "active", at: t0 + AWAY_MS }, { type: "checked", visit: 1, offer: { ...OFFER, required: true } });
    expect(promptDue(stale)).toBe(false);
  });
});

describe("Check for updates", () => {
  afterEach(() => void vi.useRealTimers());

  const answering =
    (body: unknown, ok = true): Get =>
    async () => ({ ok, json: async () => body });
  const ios = { running: { platform: "ios", build: 20, channel: "preview" } as const, source: "https://dandelist.knightaiav.com/latest.json" };
  const heard = () => {
    const offers: Offer[] = [];
    return { offers, stop: onManualOffer((o) => offers.push(o)) };
  };

  it("hands an update it finds to the prompt and says so", async () => {
    const { offers, stop } = heard();
    try {
      expect(await checkNow(ios, answering({ ios: { build: 21, version: "1.4.0", url: TESTFLIGHT } }))).toBe("offer");
      expect(offers).toEqual([{ ...OFFER, version: "1.4.0" }]);
    } finally {
      stop();
    }
  });

  it("says this is the latest when nothing is newer, and hands the prompt nothing", async () => {
    const { offers, stop } = heard();
    try {
      expect(await checkNow({ ...ios, running: { platform: "ios", build: 21, channel: "preview" } }, answering(LATEST))).toBe("none");
      expect(offers).toEqual([]);
    } finally {
      stop();
    }
  });

  it("says it couldn't check when offline, given an error page or bad JSON, or too slow, and hands the prompt nothing", async () => {
    const { offers, stop } = heard();
    try {
      expect(await checkNow(ios, async () => Promise.reject(new TypeError("Network request failed")))).toBe("failed");
      expect(await checkNow(ios, answering(LATEST, false))).toBe("failed");
      expect(await checkNow(ios, async () => ({ ok: true, json: () => Promise.reject(new SyntaxError("Unexpected token <")) }))).toBe("failed");
      vi.useFakeTimers();
      const slow = checkNow(ios, () => new Promise(() => {}), 5000);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await slow).toBe("failed");
      expect(offers).toEqual([]);
    } finally {
      stop();
    }
  });

  it("never claims the latest where there is nothing to compare", async () => {
    expect(await checkNow({ running: null, source: "/latest.json" }, answering(LATEST))).toBe("failed");
  });

  it("offers the web its reload even after this tab already tried it, because the person asked", async () => {
    const { offers, stop } = heard();
    try {
      const page = { sessionStorage: { getItem: () => "web:b2c3", setItem: () => {} }, location: { reload: vi.fn() } };
      expect(await checkNow(webUpdater("a1b2", page), answering(LATEST))).toBe("offer");
      expect(offers).toEqual([{ kind: "reload", target: "web:b2c3" }]);
    } finally {
      stop();
    }
  });

  it("shows its offer even after Later this visit, and Later closes it again", () => {
    const later = run(LAUNCH, { type: "checked", visit: 1, offer: OFFER }, { type: "answered" });
    expect(promptDue(later)).toBe(false);
    const asked = run(later, { type: "manual", offer: OFFER });
    expect(promptDue(asked)).toBe(true);
    expect(promptDue(run(asked, { type: "answered" }))).toBe(false);
  });

  it("isn't taken back by the visit's own check failing a moment later", () => {
    const asked = run(LAUNCH, { type: "manual", offer: OFFER }, { type: "checked", visit: 1, offer: null });
    expect(asked.offer).toEqual(OFFER);
    expect(promptDue(asked)).toBe(true);
  });

  it("stops handing offers to a prompt that stopped listening", async () => {
    const { offers, stop } = heard();
    stop();
    expect(await checkNow(ios, answering(LATEST))).toBe("offer");
    expect(offers).toEqual([]);
  });
});

describe("the check", () => {
  afterEach(() => void vi.useRealTimers());

  const answering = (body: unknown, ok = true) => {
    const calls: { url: string; init: Parameters<Get>[1] }[] = [];
    const get: Get = async (url, init) => {
      calls.push({ url, init });
      return { ok, json: async () => body };
    };
    return { get, calls };
  };

  it("reads the file past every cache", async () => {
    const { get, calls } = answering(shipped);
    expect(await fetchLatest("https://dandelist.knightaiav.com/latest.json", get)).toEqual(parseLatest(shipped));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://dandelist.knightaiav.com/latest.json");
    expect(calls[0]!.init.cache).toBe("no-store");
  });

  it("answers nothing for a failed request, an error page or a body that isn't JSON", async () => {
    expect(await fetchLatest("/latest.json", answering(shipped, false).get)).toBeNull();
    expect(await fetchLatest("/latest.json", async () => Promise.reject(new TypeError("Network request failed")))).toBeNull();
    expect(await fetchLatest("/latest.json", async () => ({ ok: true, json: () => Promise.reject(new SyntaxError("Unexpected token <")) }))).toBeNull();
  });

  it("gives up quietly when the server is slow, and cancels the request", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const slow: Get = (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    };
    const answer = fetchLatest("/latest.json", slow, 5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toBeNull();
    expect(signal?.aborted).toBe(true);
  });
});

describe("the web's updater", () => {
  const page = (stored: string | null = null) => {
    const store = new Map<string, string>(stored ? [["dandelist.update.tried", stored]] : []);
    const reload = vi.fn();
    return { page: { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }, location: { reload } }, reload, store };
  };

  it("asks only from a bundle that knows its version", () => {
    expect(webUpdater(undefined, page().page).running).toBeNull();
    expect(webUpdater("  ", page().page).running).toBeNull();
    expect(webUpdater("a1b2", page().page).running).toEqual({ platform: "web", version: "a1b2" });
    expect(webUpdater("a1b2", page().page).source).toBe("/latest.json");
  });

  it("remembers the reload it tried, so the same one isn't offered again in that tab", () => {
    const { page: p, reload } = page();
    const u = webUpdater("a1b2", p);
    const offer = offerFor(u.running!, LATEST, u.tried());
    expect(offer).toEqual({ kind: "reload", target: "web:b2c3" });
    u.go(offer!);
    expect(reload).toHaveBeenCalledOnce();
    // After the reload, the same old bundle (a stale cache) isn't asked again for the same version.
    expect(offerFor(u.running!, LATEST, webUpdater("a1b2", p).tried())).toBeNull();
  });

  it("still reloads when the browser refuses storage", () => {
    const reload = vi.fn();
    const refusing = {
      sessionStorage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
      location: { reload },
    };
    const u = webUpdater("a1b2", refusing);
    expect(u.tried()).toBeNull();
    u.go({ kind: "reload", target: "web:b2c3" });
    expect(reload).toHaveBeenCalledOnce();
  });
});
