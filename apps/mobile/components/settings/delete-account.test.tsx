import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import retailCopy from "../../lib/billing/retail-copy.json";
import { DeleteAccount } from "./delete-account";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ enabled: false, manage: vi.fn(), remove: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, ActivityIndicator: "Spinner", Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ api: vi.fn(), signOut: vi.fn() }) }));
vi.mock("../../lib/billing/retail", () => ({ retailEnabled: () => h.enabled }));
vi.mock("../../lib/billing/native-store", () => ({ manageStoreSubscriptions: h.manage }));
vi.mock("../../lib/motion", () => ({ haptic: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../lib/profile", () => ({ deleteAccount: h.remove }));
vi.mock("../../lib/theme", () => ({ layout: { cardPad: 8, stack: { base: 8 }, control: { primary: 44 } }, radius: { control: 8 }, type: {}, usePalette: () => ({}) }));
vi.mock("../inputs", () => ({ Field: "Field" }));
vi.mock("../lux", () => ({ ErrorLine: "ErrorLine", Glass: "Glass", QuietButton: "QuietButton" }));

let tree: ReactTestRenderer;
afterEach(async () => {
  await act(async () => tree?.unmount());
  vi.clearAllMocks();
});

it("gives native store cancellation notice and management before deletion when retail is available", async () => {
  h.enabled = true;
  await act(async () => { tree = create(<DeleteAccount onCancel={() => {}} />); });
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered.indexOf(retailCopy.deletion)).toBeLessThan(rendered.indexOf("Type DELETE to confirm"));
  await act(async () => tree.root.findByProps({ label: retailCopy.manageApple }).props.onPress());
  expect(h.manage).toHaveBeenCalledWith("ios", "ios");
  expect(h.remove).not.toHaveBeenCalled();
});

it("retains the ordinary deletion panel in a flag-off build", async () => {
  h.enabled = false;
  await act(async () => { tree = create(<DeleteAccount onCancel={() => {}} />); });
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain("Type DELETE to confirm");
  expect(rendered).not.toContain(retailCopy.deletion);
});
