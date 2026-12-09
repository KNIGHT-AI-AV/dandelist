import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The feedback pieces as screens use them, with React Native's views stood in by plain host elements. */
const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; IS_REACT_NATIVE_TEST_ENVIRONMENT?: boolean };
g.IS_REACT_ACT_ENVIRONMENT = true;
g.IS_REACT_NATIVE_TEST_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ reduced: true, haptics: [] as string[] }));

vi.mock("react-native", async () => {
  const { createElement: el } = await import("react");
  class Value {
    v: number;
    constructor(v: number) {
      this.v = v;
    }
    setValue(v: number) {
      this.v = v;
    }
    interpolate() {
      return 1;
    }
  }
  const run = { start: (done?: () => void) => done?.() };
  return {
    Animated: { View: "AnimatedView", Text: "AnimatedText", Value, timing: () => run, spring: () => run, sequence: () => run },
    Platform: { OS: "web" },
    Pressable: ({ children, ...rest }: { children: ReactNode }) => el("Pressable", rest, children),
    Text: "Text",
    View: "View",
    StyleSheet: { hairlineWidth: 1 },
  };
});
vi.mock("../lib/motion", () => ({
  ease: { out: 0 },
  native: false,
  spring: { snap: {} },
  useReducedMotion: () => h.reduced,
  usePress: () => ({ scale: 1, onPressIn() {}, onPressOut() {} }),
  haptic: { select: () => h.haptics.push("select"), success: () => h.haptics.push("success"), error: () => h.haptics.push("error") },
}));
vi.mock("../lib/theme", () => ({
  type: { label: {}, footnote: {} },
  usePalette: () => ({ ink: "#000", ink2: "#111", accent: "#c9a45c", track: "#333", onAccent: "#fff", hair: "#222" }),
}));
vi.mock("./lux", () => ({ Icon: "Icon" }));

const { CopyButton, SpringSwitch } = await import("./feedback");
const { COPIED_MS } = await import("../lib/feedback");

let root: ReactTestRenderer | undefined;
const all = (pick: (n: ReactTestInstance) => boolean) => root!.root.findAll(pick);
const is = (n: ReactTestInstance, type: string) => (n.type as unknown) === type;
const texts = () => all((n) => is(n, "Text")).map((n) => n.children.join(""));
const pressable = () => all((n) => is(n, "Pressable"))[0]!;

beforeEach(() => {
  vi.useFakeTimers();
  h.reduced = true;
  h.haptics = [];
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("CopyButton", () => {
  it("says Copied with a check, announces it, then comes back to Copy", async () => {
    const writes: string[] = [];
    const write = async (v: string) => void writes.push(v);
    await act(async () => {
      root = create(createElement(CopyButton, { value: "dk_123", write }));
    });
    expect(texts()).toContain("Copy");
    await act(async () => {
      pressable().props.onPress();
    });
    expect(writes).toEqual(["dk_123"]);
    expect(texts()).toContain("Copied");
    expect(all((n) => is(n, "Icon") && n.props.name === "check")).toHaveLength(1);
    expect(all((n) => n.props.accessibilityLiveRegion === "polite").length).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COPIED_MS + 10);
    });
    expect(texts()).toContain("Copy");
    expect(texts()).not.toContain("Copied");
  });

  it("stays on Copy when the clipboard refuses", async () => {
    await act(async () => {
      root = create(createElement(CopyButton, { value: "x", write: async () => Promise.reject(new Error("denied")) }));
    });
    await act(async () => {
      pressable().props.onPress();
    });
    expect(texts()).toContain("Copy");
  });
});

describe("SpringSwitch", () => {
  it("is a switch to screen readers, flips on press and ticks", async () => {
    const seen: boolean[] = [];
    await act(async () => {
      root = create(createElement(SpringSwitch, { value: false, onValueChange: (v: boolean) => void seen.push(v), accessibilityLabel: "Sounds" }));
    });
    const p = pressable();
    expect(p.props.accessibilityRole).toBe("switch");
    expect(p.props.accessibilityState).toEqual({ checked: false });
    expect(p.props.accessibilityLabel).toBe("Sounds");
    await act(async () => {
      p.props.onPress();
    });
    expect(seen).toEqual([true]);
    expect(h.haptics).toContain("select");
  });

  it("keeps a 44 pt target", async () => {
    await act(async () => {
      root = create(createElement(SpringSwitch, { value: true, onValueChange: () => {}, accessibilityLabel: "Daily pick" }));
    });
    const style = [pressable().props.style].flat().reduce((a: object, s: object) => ({ ...a, ...s }), {}) as { minHeight?: number; minWidth?: number };
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.minWidth).toBeGreaterThanOrEqual(44);
  });
});
