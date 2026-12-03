import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseLatest } from "../lib/update-core";
import { ContinueOnPhone, NativeFirstLanding, publicStoreLinks } from "./native-first.web";

vi.mock("../lib/theme", () => ({ fonts: {}, space: {}, usePalette: () => ({ ink: "#111", ink3: "#555" }) }));

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean };
g.IS_REACT_ACT_ENVIRONMENT = true;
g.IS_REACT_NATIVE_TEST_ENVIRONMENT = true;

const ios = "https://apps.apple.com/us/app/dandelist/id6827360772";
const android = "https://play.google.com/store/apps/details?id=com.knightaiav.dandelist";

describe("Dandelist public store links", () => {
  it("keeps preview-only or unavailable feeds out of the public handoff", () => {
    expect(publicStoreLinks(null)).toEqual([]);
    expect(publicStoreLinks(parseLatest({
      ios: { build: 53, url: "https://testflight.apple.com/join/preview" },
      android: { preview: { build: 29, url: "https://example.com/preview.apk" } },
    }))).toEqual([]);
  });

  it("allows one verified public store independently", () => {
    expect(publicStoreLinks(parseLatest({
      ios: { store: { build: 55, url: ios } },
      android: { store: { build: 33, url: android, staged: true } },
    }))).toEqual([{ label: "App Store", url: ios }]);
  });

  it("uses only the two product listings from the stable entries", () => {
    expect(publicStoreLinks(parseLatest({
      ios: { store: { build: 55, url: ios } },
      android: { store: { build: 33, url: android } },
    }))).toEqual([{ label: "App Store", url: ios }, { label: "Google Play", url: android }]);
  });

  it("rejects other apps and enrollment URLs even on the real store hosts", () => {
    expect(publicStoreLinks(parseLatest({
      ios: { store: { build: 55, url: "https://apps.apple.com/us/app/other/id123" } },
      android: { store: { build: 33, url: "https://play.google.com/apps/testing/com.knightaiav.dandelist" } },
    }))).toEqual([]);
    expect(publicStoreLinks(parseLatest({
      android: { store: { build: 33, url: android + "&id=other.app" } },
    }))).toEqual([]);
  });
});

describe("Dandelist rendered store actions", () => {
  const apple = { store: { build: 55, url: ios } };
  const play = { store: { build: 33, url: android } };
  const previews = {
    ios: { build: 53, url: "https://testflight.apple.com/join/preview" },
    android: { preview: { build: 29, url: "https://example.com/preview.apk" } },
  };
  const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 };
  const pixel = { userAgent: "Mozilla/5.0 (Linux; Android 10; K) Chrome/131.0.0.0 Mobile", platform: "Linux armv8l", maxTouchPoints: 5 };
  const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 0 };
  const ipad = { ...mac, maxTouchPoints: 5 };
  const desktopTouch = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 5 };
  const ambiguous = { ...pixel, userAgent: "Mozilla/5.0 (iPhone; Android)", platform: "" };
  let tree: ReactTestRenderer | undefined;

  async function mount(device: typeof iphone, manifest: unknown, surface = NativeFirstLanding) {
    vi.stubGlobal("navigator", device);
    vi.stubGlobal("fetch", async () => Response.json(manifest));
    await act(async () => { tree = create(createElement(surface)); });
  }

  afterEach(async () => {
    await act(async () => { tree?.unmount(); });
    tree = undefined;
    vi.unstubAllGlobals();
  });

  const links = () => tree!.root.findAllByType("a").map((node) => node.props.href);
  const statuses = () => tree!.root.findAllByType("li").map((node) => node.children.join(""));
  const paragraphs = () => tree!.root.findAllByType("p").map((node) => node.children.join(""));

  it.each([
    ["iPhone before either public launch", iphone, previews, []],
    ["Android before either public launch", pixel, previews, []],
    ["Android during Apple-only launch", pixel, { ios: apple }, []],
    ["iPhone during Play-only launch", iphone, { android: play }, []],
    ["iPhone after both launches", iphone, { ios: apple, android: play }, [ios]],
    ["Android after both launches", pixel, { ios: apple, android: play }, [android]],
    ["desktop after both launches", mac, { ios: apple, android: play }, [ios, android]],
    ["iPad in desktop mode after both launches", ipad, { ios: apple, android: play }, [ios]],
    ["touchscreen desktop after both launches", desktopTouch, { ios: apple, android: play }, [ios, android]],
    ["ambiguous phone markers", ambiguous, { ios: apple, android: play }, [ios, android]],
  ] as const)("%s shows the applicable public download and keeps web entry", async (_label, device, manifest, stores) => {
    await mount(device, manifest);
    expect(links().filter((href) => href.startsWith("https://"))).toEqual(stores);
    expect(links()).toContain("/welcome");
    expect(links()).toContain("/sign-in");
    expect(links()).toContain("/membership");
    expect(links()).not.toContain("/film/");
    expect(paragraphs()).toContain("$9.99 USD per month");
    const unavailable = ["App Store", "Google Play"].filter((label) =>
      label === "App Store" ? !("ios" in manifest && "store" in manifest.ios) : !("android" in manifest && "store" in manifest.android)
    );
    expect(statuses()).toEqual(unavailable.map((label) => `${label} \u00b7 Coming soon`));
  });

  it("keeps the same-account guidance and the applicable link in the saved-list disclosure", async () => {
    await mount(iphone, { ios: apple, android: play }, ContinueOnPhone);
    expect(links()).toEqual([]);
    await act(async () => { tree!.root.findByType("details").props.onToggle({ currentTarget: { open: true } }); });
    expect(links()).toEqual([ios]);
    expect(paragraphs()).toContain("Sign in with the same account on your phone to see your saved wishes.");
  });
});
