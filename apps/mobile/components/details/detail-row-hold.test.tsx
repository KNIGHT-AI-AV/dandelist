import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, View: "View", Text: "Text", Pressable: "Pressable", Animated: { View: "AnimatedView" } }));
vi.mock("../../lib/theme", async () => { const p = await import("../../lib/palette"); return { ...p, usePalette: () => p.THEMES.ivory.palette, useType: () => ({ title3: {} }) }; });
vi.mock("../../lib/currency", () => ({ useMoney: () => ({ symbol: "$", format: () => "$1" }) }));
vi.mock("../../lib/motion", () => ({ usePress: () => ({ scale: 1, onPressIn() {}, onPressOut() {} }) }));
vi.mock("../../lib/worth", () => ({ isPriceless: () => false, priceWords: () => "one dollar", worthOf: () => undefined, INFINITY: "∞" }));
vi.mock("../lux", () => ({ Money: "Money", Photo: "Photo" }));
vi.mock("../list/swipe-remove", () => ({ SwipeToRemove: "SwipeToRemove" }));
vi.mock("./tier-pips", () => ({ TierPips: "TierPips" }));
const { DetailRow } = await import("./detail-row");

it("removes on press-and-hold, never on a sideways swipe: the swipe belongs to the pages (owner, 2026-12-02)", () => {
  const onRemove = vi.fn(), onOpen = vi.fn();
  const w = { id: "1", name: "Audi R8", kind: "buy", tier: "must", item: { id: "1", upfrontCents: 100, recurring: [] }, details: {}, createdAt: "2026-12-01T00:00:00Z" };
  let root!: ReturnType<typeof create>;
  act(() => { root = create(createElement(DetailRow, { w: w as never, onOpen, onRemove })); });
  expect(root.root.findAll((n) => (n.type as unknown) === "SwipeToRemove")).toHaveLength(0);
  const row = root.root.find((n) => (n.type as unknown) === "Pressable");
  act(() => row.props.onLongPress());
  expect(onRemove).toHaveBeenCalledWith(w);
  act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: "remove" } }));
  expect(onRemove).toHaveBeenCalledTimes(2);
  act(() => row.props.onPress());
  expect(onOpen).toHaveBeenCalledWith(w);
});
