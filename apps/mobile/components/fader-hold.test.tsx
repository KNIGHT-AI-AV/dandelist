import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ hold: vi.fn() }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, View: "View", Text: "Text",
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Animated: { View: "AnimatedView", Value: class { constructor(public v: number) {} interpolate() { return 0; } }, spring: () => ({ start() {} }) },
}));
vi.mock("../lib/theme", async () => { const p = await import("../lib/palette"); return { ...p, usePalette: () => p.THEMES.ivory.palette }; });
vi.mock("../lib/motion", () => ({ haptic: { select() {}, soft() {} }, native: false, spring: { press: {} } }));
vi.mock("../lib/tick", () => ({ tick() {} }));
vi.mock("../lib/viewport", () => ({ zoom: () => 1 }));
vi.mock("./home/pager", () => ({ usePageSwipe: () => ({ hold: h.hold }) }));
const { Fader } = await import("./fader");

it("holds the page ring while a finger is anywhere on the fader, so a drag never turns the page (owner, 2026-12-02)", () => {
  let root!: ReturnType<typeof create>;
  act(() => { root = create(createElement(Fader, { value: 100, steps: [100, 200, 300], onChange() {}, label: "Income a year", valueText: "$1", labels: [{ cents: 100, text: "$1" }] })); });
  const outer = root.root.findAll((n) => typeof n.props.onTouchStart === "function")[0]!;
  act(() => outer.props.onTouchStart());
  expect(h.hold).toHaveBeenLastCalledWith(true);
  // On the web the pager frees the ring after a touch starts, so every move holds it again before the pager decides.
  h.hold.mockClear();
  act(() => outer.props.onTouchMove());
  expect(h.hold).toHaveBeenLastCalledWith(true);
  act(() => outer.props.onTouchEnd());
  expect(h.hold).toHaveBeenLastCalledWith(false);
  act(() => outer.props.onTouchStart());
  act(() => outer.props.onTouchCancel());
  expect(h.hold).toHaveBeenLastCalledWith(false);
});
