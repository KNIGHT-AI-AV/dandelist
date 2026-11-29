import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ push: vi.fn(), accept: vi.fn(), state: "required" }));
vi.mock("expo-router", () => ({ router: { push: h.push, replace: vi.fn() }, Redirect: "Redirect" }));
vi.mock("react-native", () => ({ ScrollView: "ScrollView", Text: "Text", View: "View", useWindowDimensions: () => ({ width: 390 }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ status: "signedIn", signOut: vi.fn() }) }));
vi.mock("../lib/account-consent", () => ({ useAccountConsent: () => ({ state: h.state, accept: h.accept }) }));
vi.mock("../lib/theme", () => ({ space: { 4: 4, 24: 24 }, type: {}, layout: { gutter: () => 24, column: 600, stack: {} }, usePalette: () => ({}), useType: () => ({}) }));
vi.mock("./atmosphere", () => ({ Atmosphere: "Atmosphere" }));
vi.mock("../lib/landmark", () => ({ MAIN: {} }));
vi.mock("./consent-gate", () => ({ takeReturn: () => null }));
vi.mock("./lux", () => Object.fromEntries(["AgentDot", "ErrorLine", "Eyebrow", "PrimaryButton", "QuietButton", "Wordmark"].map(n => [n, n])));
vi.mock("./settings/delete-account", () => ({ DeleteAccount: "ExistingDeleteAccount" }));
import ConsentPage from "../app/consent";
import DeleteAccountPage from "../app/delete-account";

it("MG0197 consent links to the existing deletion UI without accepting or retrying consent", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (h.state of ["required", "failed", "checking", "none"]) {
    let root!: ReturnType<typeof create>;
    act(() => { root = create(createElement(ConsentPage)); });
    act(() => { root.root.findAllByType("QuietButton" as never).find(n => n.props.label === "Delete account")!.props.onPress(); });
    expect(h.push).toHaveBeenCalledWith("/delete-account");
    act(() => root.unmount());
    act(() => { root = create(createElement(DeleteAccountPage)); });
    expect(root.root.findAllByType("ExistingDeleteAccount" as never)).toHaveLength(1);
    expect(h.accept).not.toHaveBeenCalled();
    act(() => root.unmount());
  }
});
