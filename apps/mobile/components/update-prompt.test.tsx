import { createElement, Fragment, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endTask, startTask } from "../lib/activity";
import { MembershipContext, type UI } from "../lib/membership/ui";
import type { Get, Latest, Offer, Updater } from "../lib/update";

/**
 * The update prompt as the app mounts it: the real prompt over the real rules (lib/update-core.ts), the real membership
 * context and the real activity tasks, with React Native's views stood in by plain host elements, latest.json's answer
 * stood in by the test and time run on fake timers so the home's calm can be waited out.
 */
const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean };
g.IS_REACT_ACT_ENVIRONMENT = true;
// The renderer React Native's own test setup uses; this flag is how that setup says so.
g.IS_REACT_NATIVE_TEST_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  path: "/wishes",
  latest: null as Latest | null,
  go: [] as Offer[],
  running: { platform: "ios", build: 20, channel: "preview" } as { platform: "ios"; build: number; channel: "store" | "preview" } | { platform: "web"; version: string },
}));

vi.mock("expo-router", () => ({ usePathname: () => h.path }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", async () => {
  const { createElement: el } = await import("react");
  class Value {
    interpolate() {
      return 1;
    }
  }
  const run = { start: (done?: () => void) => done?.() };
  return {
    Animated: { View: "AnimatedView", Value, timing: () => run, spring: () => run, parallel: () => run },
    AppState: { addEventListener: () => ({ remove() {} }) },
    Modal: ({ children, onRequestClose }: { children: ReactNode; onRequestClose(): void }) => el("Modal", { onRequestClose }, children),
    Platform: { OS: "ios" },
    Pressable: "Pressable",
    StyleSheet: { absoluteFill: {} },
    Text: "Text",
    TextInput: { State: { currentlyFocusedInput: () => null } },
    View: "View",
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});
vi.mock("../lib/motion", () => ({ ease: { out: 0 }, native: false, spring: { snap: {} }, step: { inMs: 1, outMs: 1 }, useReducedMotion: () => true }));
vi.mock("../lib/theme", () => ({
  layout: { gutter: () => 16, stack: { tight: 8, base: 16 } },
  radius: { lg: 16 },
  shadow: { lift: "" },
  space: { 4: 4, 12: 12, 24: 24 },
  type: { title3: {}, callout: {} },
  usePalette: () => ({ sheet: "#fff", ink: "#000", ink2: "#111", bgRgb: "0,0,0" }),
}));
vi.mock("./list/metrics", () => ({ SCRIM: 0.5 }));
vi.mock("./lux", () => ({ Glass: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children), PrimaryButton: "PrimaryButton", QuietButton: "QuietButton" }));
vi.mock("../lib/update", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/update")>();
  const updater: Updater = {
    get running() {
      return h.running;
    },
    source: "https://dandelist.knightaiav.com/latest.json",
    tried: () => null,
    go: (offer) => void h.go.push(offer),
  };
  return { ...real, updater, fetchLatest: async () => h.latest };
});

const { UpdatePrompt, checkNote } = await import("./update-prompt");
const { checkNow, parseLatest, updater } = await import("../lib/update");

const TESTFLIGHT = "https://testflight.apple.com/join/tuh4Jxkw";
const APP_STORE = "https://apps.apple.com/app/id6827360772";
const CALM = { display: null, inline: null, busy: false } as unknown as UI;
let root: ReactTestRenderer | undefined;
let ui: UI = CALM;

const tree = () => createElement(MembershipContext.Provider, { value: ui }, createElement(UpdatePrompt));
async function mount() {
  await act(async () => {
    root = create(tree());
  });
}
async function membership(next: Partial<UI>) {
  ui = { ...CALM, ...next } as UI;
  await act(async () => root!.update(tree()));
}
/** Long enough for the home to count as calm (SETTLE_MS), with the polls between. */
async function settle(ms = 2000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const all = (pick: (n: ReactTestInstance) => boolean) => root!.root.findAll(pick);
const is = (n: ReactTestInstance, type: string) => (n.type as unknown) === type;
const card = () => all((n) => is(n, "Modal")).length > 0;
const texts = () => all((n) => is(n, "Text")).map((n) => n.children.join(""));
const button = (type: "PrimaryButton" | "QuietButton") => all((n) => is(n, type))[0];
const answering =
  (body: unknown): Get =>
  async () => ({ ok: true, json: async () => body });

beforeEach(() => {
  vi.useFakeTimers();
  h.path = "/wishes";
  h.go = [];
  h.running = { platform: "ios", build: 20, channel: "preview" };
  ui = CALM;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("the prompt's words", () => {
  it("names the version when latest.json gives one, with Later", async () => {
    h.latest = parseLatest({ ios: { build: 21, version: "1.4.0", url: TESTFLIGHT } });
    await mount();
    await settle();
    expect(texts()).toEqual(["A new version is out", "Update to get version 1.4.0. Your list stays just as it is."]);
    expect(button("PrimaryButton")?.props.label).toBe("Update");
    expect(button("QuietButton")?.props.label).toBe("Later");
  });

  it("keeps today's words when the version is missing or invalid", async () => {
    for (const version of [undefined, "1.4.0-beta"]) {
      h.latest = parseLatest({ ios: { build: 21, version, url: TESTFLIGHT } });
      await mount();
      await settle();
      expect(texts()).toEqual(["A new version is out", "Update to get it. Your list stays just as it is."]);
      await act(async () => root!.unmount());
    }
  });

  it("never names a version on the web's reload", async () => {
    h.running = { platform: "web", version: "a1b2" };
    h.latest = parseLatest({ ios: { build: 21, version: "1.4.0", url: TESTFLIGHT }, web: { version: "b2c3" } });
    await mount();
    await settle();
    expect(texts()).toEqual(["A new version is out", "Reload to get it. Your list stays just as it is."]);
    expect(button("PrimaryButton")?.props.label).toBe("Reload");
  });
});

describe("an update required by minBuild", () => {
  beforeEach(() => {
    h.running = { platform: "ios", build: 20, channel: "store" };
  });

  it("has no Later, and neither the page around it nor back closes it", async () => {
    h.latest = parseLatest({ ios: { store: { build: 21, version: "1.4.0", minBuild: 21, url: APP_STORE } } });
    await mount();
    await settle();
    expect(texts()).toEqual(["Update required", "Update to version 1.4.0 to keep using Dandelist. Your list stays just as it is."]);
    expect(button("QuietButton")).toBeUndefined();
    await act(async () => {
      all((n) => is(n, "Pressable"))[0]!.props.onPress();
      all((n) => is(n, "Modal"))[0]!.props.onRequestClose();
    });
    await settle();
    expect(card()).toBe(true);
  });

  it("opens the link and stays, so it is still there when the person comes back", async () => {
    h.latest = parseLatest({ ios: { store: { build: 21, minBuild: 21, url: APP_STORE } } });
    await mount();
    await settle();
    expect(texts()).toEqual(["Update required", "Update to keep using Dandelist. Your list stays just as it is."]);
    await act(async () => button("PrimaryButton")!.props.onPress());
    expect(h.go).toEqual([{ kind: "store", url: APP_STORE, target: "ios:21", required: true }]);
    await settle();
    expect(card()).toBe(true);
  });

  it("still waits for the calm home: off the home it hides, and back on it it shows again", async () => {
    h.latest = parseLatest({ ios: { store: { build: 21, minBuild: 21, url: APP_STORE } } });
    await mount();
    await settle();
    expect(card()).toBe(true);
    h.path = "/wishes/new";
    await act(async () => root!.update(tree()));
    expect(card()).toBe(false);
    h.path = "/wishes";
    await act(async () => root!.update(tree()));
    expect(card()).toBe(false);
    await settle();
    expect(card()).toBe(true);
  });

  it("is an ordinary offer with Later at or above minBuild", async () => {
    h.running = { platform: "ios", build: 21, channel: "store" };
    h.latest = parseLatest({ ios: { store: { build: 22, minBuild: 21, url: APP_STORE } } });
    await mount();
    await settle();
    expect(texts()[0]).toBe("A new version is out");
    expect(button("QuietButton")?.props.label).toBe("Later");
  });
});

describe("never mid-task", () => {
  beforeEach(() => {
    h.latest = parseLatest({ ios: { build: 21, url: TESTFLIGHT } });
  });

  for (const [what, busy] of [
    ["a membership sheet is shown", { display: { surface: "S8" } }],
    ["the inline limit notice waits", { inline: { kind: "hunt", title: "Leica Q3", resume() {}, free() {} } }],
    ["a purchase is under way", { busy: true }],
  ] as const) {
    it(`waits while ${what}, then shows once the home is calm`, async () => {
      ui = { ...CALM, ...busy } as UI;
      await mount();
      await settle(5000);
      expect(card()).toBe(false);
      await membership({});
      expect(card()).toBe(false);
      await settle();
      expect(card()).toBe(true);
    });
  }

  it("waits while a hunt runs, then shows once it ends", async () => {
    const id = startTask("Checking the price of the Leica Q3");
    try {
      await mount();
      await settle(5000);
      expect(card()).toBe(false);
    } finally {
      await act(async () => endTask(id));
    }
    await settle();
    expect(card()).toBe(true);
  });

  it("steps aside when a membership sheet opens over it, without counting as Later", async () => {
    await mount();
    await settle();
    expect(card()).toBe(true);
    await membership({ display: { surface: "S8" } } as Partial<UI>);
    expect(card()).toBe(false);
    await membership({});
    await settle();
    expect(card()).toBe(true);
  });
});

describe("Check for updates", () => {
  it("shows the prompt again after Later when it finds an update", async () => {
    h.latest = parseLatest({ ios: { build: 21, url: TESTFLIGHT } });
    await mount();
    await settle();
    await act(async () => button("QuietButton")!.props.onPress());
    await settle(5000);
    expect(card()).toBe(false);
    let result: string | undefined;
    await act(async () => {
      result = await checkNow(updater, answering({ ios: { build: 22, version: "1.5", url: TESTFLIGHT } }));
    });
    expect(result).toBe("offer");
    await settle();
    expect(texts()).toEqual(["A new version is out", "Update to get version 1.5. Your list stays just as it is."]);
  });

  it("leaves the screen alone when there is nothing newer or no answer", async () => {
    h.latest = null;
    await mount();
    await settle();
    let results: string[] = [];
    await act(async () => {
      results = [await checkNow(updater, answering({ ios: { build: 20, url: TESTFLIGHT } })), await checkNow(updater, async () => Promise.reject(new TypeError("offline")))];
    });
    expect(results).toEqual(["none", "failed"]);
    await settle(5000);
    expect(card()).toBe(false);
  });

  it("says what it found under the row", () => {
    expect([null, "checking", "offer", "none", "failed"].map((s) => checkNote(s as Parameters<typeof checkNote>[0]))).toEqual([null, "Checking now", null, "You have the latest version", "Couldn't check right now"]);
  });
});

describe("stale and offline", () => {
  it("shows nothing when the visit's check gets no answer", async () => {
    h.latest = null;
    await mount();
    await settle(5000);
    expect(card()).toBe(false);
  });
});

describe("store routing", () => {
  it("shows a store build nothing when only the preview route is higher", async () => {
    h.running = { platform: "ios", build: 20, channel: "store" };
    h.latest = parseLatest({ ios: { build: 99, minBuild: 99, url: TESTFLIGHT } });
    await mount();
    await settle(5000);
    expect(card()).toBe(false);
  });

  it("sends a store build only to the official listing", async () => {
    h.running = { platform: "ios", build: 20, channel: "store" };
    h.latest = parseLatest({ ios: { build: 99, url: TESTFLIGHT, store: { build: 21, version: "1.4.0", url: APP_STORE } } });
    await mount();
    await settle();
    expect(texts()).toEqual(["A new version is out", "Update to get version 1.4.0. Your list stays just as it is."]);
    await act(async () => button("PrimaryButton")!.props.onPress());
    expect(h.go).toEqual([{ kind: "store", url: APP_STORE, target: "ios:21", version: "1.4.0" }]);
  });
});
