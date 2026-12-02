import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Wish } from "../../lib/wishes";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Owner, 2026-12-02: "things collide, cards don't look smooth and solid". Measured: every re-sort slid each card from its
// old slot to its new one at once, so cards passed through each other (240 px overlaps, up to 19 crossings).
const h = vi.hoisted(() => ({ spring: vi.fn(), timing: vi.fn() }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, View: "View", Text: "Text", Pressable: "Pressable",
  Animated: {
    View: "AnimatedView", Text: "AnimatedText",
    Value: class { v: number; constructor(v: number) { this.v = v; } setValue(v: number) { this.v = v; } stopAnimation() {} interpolate() { return 0; } },
    add: () => 0, multiply: () => 0, divide: () => 0,
    spring: (...a: unknown[]) => { h.spring(...a); return { start() {} }; },
    timing: (...a: unknown[]) => { h.timing(...a); return { start: (cb?: (r: { finished: boolean }) => void) => cb?.({ finished: true }), stop() {} }; },
  },
}));
vi.mock("@dandelist/cost", () => ({ recurringBreakdown: () => ({ perMonth: 0 }) }));
vi.mock("../../lib/currency", () => ({ useMoney: () => ({ symbol: "$", format: () => "100" }) }));
vi.mock("../../lib/motion", () => ({ ease: { out: {} }, spring: { snap: {}, settle: {} }, native: false, haptic: { select() {} }, useReducedMotion: () => false, usePress: () => ({ scale: 1, onPressIn() {}, onPressOut() {} }) }));
vi.mock("../../lib/theme", async () => { const p = await import("../../lib/palette"); return { ...p, usePalette: () => p.THEMES.ivory.palette }; });
vi.mock("../../lib/membership/ui", () => ({ useMembershipTasks: () => ({ begin: () => () => {} }) }));
vi.mock("../../lib/worth", () => ({ isPriceless: () => false, priceWords: () => "Synthetic price" }));
vi.mock("../../lib/photo-credit", () => ({ isSimilarPhoto: () => false }));
vi.mock("../lux", () => ({ Money: "Money", Photo: "Photo", Shade: "Shade" }));
vi.mock("../list/card-line", () => ({ CardLine: "CardLine" }));
vi.mock("../worth", () => ({ savedGlyph: () => "" }));
const { GrowingCards, PRESS_DELAY } = await import("./growing-cards");

const wish = (id: string): Wish => ({ id, name: `Wish ${id}`, kind: "buy", tier: "nice", details: {}, item: { id, upfrontCents: 100, recurring: [] }, createdAt: "2026-11-28T20:00:00Z" });
const cards = (ids: string[]) => createElement(GrowingCards, { wishes: ids.map(wish), g: { rest: 200, grow: 100, gap: 3 }, scrollY: { interpolate: () => 0 } as never, listTop: 0, focus: 0, width: 390, onOpen() {}, onQuick() {}, onRemove() {} });
let root: ReactTestRenderer | null = null;
beforeEach(() => vi.clearAllMocks());
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

it("a re-sort never slides cards through each other: no glide, the new order fades in once", async () => {
  await act(async () => { root = create(cards(["a", "b", "c", "d"])); });
  vi.clearAllMocks();
  await act(async () => root!.update(cards(["d", "c", "b", "a"])));
  expect(h.spring).not.toHaveBeenCalled();
  expect(h.timing).toHaveBeenCalledTimes(1);
});

it("a removal still glides the cards under it up into the gap", async () => {
  await act(async () => { root = create(cards(["a", "b", "c", "d"])); });
  vi.clearAllMocks();
  await act(async () => root!.update(cards(["a", "c", "d"])));
  expect(h.spring).toHaveBeenCalledTimes(2);
  expect(h.timing).not.toHaveBeenCalled();
});

it("clears a removal glide on re-sort even when the card keeps its index", async () => {
  await act(async () => { root = create(cards(["a", "b", "c", "d"])); });
  await act(async () => root!.update(cards(["a", "c", "d"])));
  const [shift] = h.spring.mock.calls.at(-1)!;
  expect(shift.v).toBe(203);
  const stop = vi.spyOn(shift, "stopAnimation");
  await act(async () => root!.update(cards(["c", "a", "d"])));
  expect(stop).toHaveBeenCalled();
  expect(shift.v).toBe(0);
  expect(h.spring).toHaveBeenCalledTimes(2);
});

it("only the visibly clipped card owns the native tap and hold target", async () => {
  await act(async () => { root = create(cards(["a"])); });
  const press = root!.root.findByType("Pressable" as never);
  expect(press.parent?.props.style.overflow).toBe("hidden");
  expect(press.parent?.props.pointerEvents).toBe("box-none");
  expect(press.props.style).toMatchObject({ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 });
  expect(typeof press.props.onPress).toBe("function");
  expect(typeof press.props.onLongPress).toBe("function");
});

it("a card is one solid layer: nothing under it, no Remove words, no sideways wrapper", async () => {
  await act(async () => { root = create(cards(["a"])); });
  // "Remove" stays as the screen reader's action; no visible word sits under the photograph any more.
  expect(root!.root.findAll((n) => (n.type === ("Text" as never) || n.type === ("AnimatedText" as never)) && n.props.children === "Remove")).toHaveLength(0);
  expect(JSON.stringify(root!.toJSON())).not.toContain("translateX");
});

it("a scroll that starts on a card doesn't press it: the press waits like a native scroll view", async () => {
  await act(async () => { root = create(cards(["a"])); });
  const press = root!.root.findByType("Pressable" as never);
  expect(PRESS_DELAY).toBeGreaterThanOrEqual(100);
  expect(PRESS_DELAY).toBeLessThanOrEqual(150);
  expect(press.props.unstable_pressDelay).toBe(PRESS_DELAY);
  expect(press.props.delayPressIn).toBe(PRESS_DELAY);
});
