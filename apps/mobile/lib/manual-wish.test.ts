import type { SellerLinkPreview } from "@dandelist/catalogue";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ManualWish from "../app/wishes/manual";

const h = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  add: vi.fn(),
  back: vi.fn(),
  open: vi.fn(),
  signIn: 1,
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View", Pressable: "Pressable", Linking: { openURL: h.open }, useWindowDimensions: () => ({ width: 390 }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("expo-router", () => ({ router: { back: h.back, canGoBack: () => true }, useLocalSearchParams: () => ({}) }));
vi.mock("../components/inputs", () => ({
  Field: "Field", FieldError: "FieldError", KeyboardDock: "KeyboardDock", KeyboardScroll: "KeyboardScroll",
  MoneyField: "MoneyField", dockRoom: () => 20,
}));
vi.mock("../components/lux", () => ({ Chip: "Chip", Eyebrow: "Eyebrow", PrimaryButton: "PrimaryButton", QuietButton: "QuietButton" }));
vi.mock("../components/statement", () => ({ Statement: "Statement" }));
vi.mock("../components/atmosphere", () => ({ Atmosphere: "Atmosphere" }));
vi.mock("./motion", () => ({ haptic: { soft: vi.fn(), error: vi.fn() } }));
vi.mock("./theme", () => ({
  layout: { control: { primary: 50, chip: 44 }, gutter: () => 16, stack: { tight: 8 }, contentTop: 20, list: 600 },
  space: { 20: 20 }, usePalette: () => ({}), useType: () => ({}),
}));
vi.mock("./landmark", () => ({ MAIN: {} }));
vi.mock("./auth", () => ({ useAuth: () => ({ api: h.api }), currentSignIn: () => h.signIn, bindToSignIn: () => h.api }));
vi.mock("./wishes", () => ({ useWishes: () => ({ add: h.add }) }));
vi.mock("./membership/ui", () => ({ useMembershipUI: () => ({}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const url = "https://merchant.example/camera";
const preview: SellerLinkPreview = {
  url,
  confirmation: "local-confirmation",
  photoCandidate: true,
  price: { name: "Field Camera 35 Black", checkedAt: "2026-11-29T19:00:00Z", source: { currency: "EUR", price: 249.95, rate: 1.2, rateDate: "2026-11-27" }, upfrontCents: 29994 },
};
let root: ReactTestRenderer;
const control = (type: string, label: string) => root.root.find((n) => n.type as unknown === type && n.props.label === label).props;
const enterLink = (value: string) => act(async () => control("Field", "Seller link (optional)").onChangeText(value));
const press = (type: string, label: string) => act(async () => control(type, label).onPress());
const displayed = () => root.root.findAll((n) => n.type as unknown === "Text").flatMap((n) => n.children).filter((n) => typeof n === "string");

beforeEach(async () => {
  h.api.mockReset();
  h.add.mockReset();
  h.back.mockClear();
  h.open.mockClear();
  h.signIn = 1;
  await act(async () => { root = create(createElement(ManualWish)); });
});
afterEach(async () => { await act(async () => root.unmount()); });

describe("manual wish link", () => {
  it("shows the exact source amount and requires selection before using it in a save", async () => {
    h.api.mockResolvedValueOnce(Response.json(preview));
    await enterLink(url);
    await press("QuietButton", "Check link");
    expect(displayed()).toContain("249.95 EUR");
    expect(displayed()).toContain("Field Camera 35 Black");
    expect(displayed()).toContain("Checked on 2026-11-29");
    await act(async () => root.root.findByProps({ accessibilityRole: "link" }).props.onPress());
    expect(h.open).toHaveBeenCalledWith(url);
    expect(h.add).not.toHaveBeenCalled();
    expect(control("Field", "What is it?").value).toBe("");
    await press("QuietButton", "Use this price");
    await act(async () => control("Field", "Why do you want it? (optional)").onChangeText("For trips"));
    expect(control("MoneyField", "Price upfront (USD, optional)").cents).toBe(29994);
    await press("PrimaryButton", "Save wish");
    expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ name: "Field Camera 35 Black", sellerUrl: url, sellerConfirmation: "local-confirmation", upfrontCents: 29994, note: "For trips" }));
    expect(h.add.mock.calls[0]?.[0]).not.toHaveProperty("includeSellerPhoto");
    expect(h.add.mock.calls[0]?.[0].details).toEqual({ manualEntry: true });
    expect(h.back).toHaveBeenCalledOnce();
  });

  it("includes a photo only after the person selects its link", async () => {
    h.api.mockResolvedValueOnce(Response.json(preview));
    await enterLink(url);
    await press("QuietButton", "Check link");
    await press("QuietButton", "Use this price");
    expect(control("Chip", "Keep seller photo link").selected).toBe(false);
    await press("Chip", "Keep seller photo link");
    expect(control("Chip", "Keep seller photo link").selected).toBe(true);
    await press("PrimaryButton", "Save wish");
    expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ includeSellerPhoto: true }));
    expect(h.api).toHaveBeenCalledTimes(1);
  });

  it("keeps an unreadable link without a price and ignores old previews after changing the link", async () => {
    let complete!: (response: Response) => void;
    await act(async () => control("Field", "What is it?").onChangeText("My original wish"));
    h.api.mockResolvedValueOnce(Response.json(preview));
    await enterLink(url);
    await press("QuietButton", "Check link");
    await press("QuietButton", "Use this price");
    h.api.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    await act(async () => { control("QuietButton", "Check link").onPress(); });
    await enterLink("https://merchant.example/other");
    await act(async () => complete(Response.json(preview)));
    expect(displayed()).not.toContain("249.95 EUR");
    expect(control("Field", "What is it?").value).toBe("My original wish");
    expect(control("MoneyField", "Price upfront (USD, optional)").cents).toBeNull();
    h.api.mockResolvedValueOnce(Response.json({ url: "https://merchant.example/other" }));
    await press("QuietButton", "Check link");
    expect(displayed()).toContain("Price unverified. Keep the link and enter your own price or leave it blank.");
    await press("PrimaryButton", "Save wish");
    expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ name: "My original wish", sellerUrl: "https://merchant.example/other", sellerConfirmation: undefined, upfrontCents: 0, noPriceYet: true }));
  });
});
