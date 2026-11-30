import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SellerSource } from "./seller-source";
import type { Wish } from "../../lib/wishes";

const h = vi.hoisted(() => ({
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  reload: vi.fn(),
  open: vi.fn(),
  account: 1,
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View", Pressable: "Pressable", Linking: { openURL: h.open } }));
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ api: h.api }), currentSignIn: () => h.account, bindToSignIn: () => h.api }));
vi.mock("../../lib/dream", () => ({ webOnly: (url: string) => url }));
vi.mock("../../lib/rechecks", () => ({ holdWish: async (_id: string, update: () => Promise<void>) => { await update(); return true; } }));
vi.mock("../../lib/wishes", () => ({ useWishes: () => ({ reload: h.reload }) }));
vi.mock("../../lib/theme", () => ({ layout: { control: { chip: 44 }, stack: { tight: 8 } }, usePalette: () => ({}), useType: () => ({}) }));
vi.mock("../lux", () => ({ ErrorLine: "ErrorLine", PrimaryButton: "PrimaryButton", QuietButton: "QuietButton" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const seller: SellerLink = {
  url: "https://merchant.example/camera",
  photoUrl: "https://merchant.example/photo.webp",
  price: { name: "Field Camera 35 Black", sku: "FC35-B", checkedAt: "2026-11-29T19:00:00Z", source: { currency: "EUR", price: 249.95, rate: 1.2, rateDate: "2026-11-27" }, upfrontCents: 29994 },
};
const wish: Wish = {
  id: "local-wish", name: "My camera", kind: "buy", tier: "nice", createdAt: "2026-11-29T19:00:00Z",
  details: { sellerLink: seller }, item: { id: "local-wish", upfrontCents: 29994, recurring: [] },
};
const preview: SellerLinkPreview = {
  url: seller.url, confirmation: "recheck-token",
  price: { ...seller.price!, checkedAt: "2026-11-30T19:00:00Z", upfrontCents: 28000, source: { ...seller.price!.source, price: 235.95 } },
};
const path = "/wishes/local-wish/seller-link";
let root: ReactTestRenderer;
const button = (type: string, label: string) => root.root.find((n) => n.type as unknown === type && n.props.label === label).props;
const press = (type: string, label: string) => act(async () => button(type, label).onPress());
const words = () => root.root.findAll((n) => n.type as unknown === "Text").flatMap((n) => n.children).filter((n) => typeof n === "string");

beforeEach(async () => {
  h.api.mockReset();
  h.reload.mockClear();
  h.open.mockClear();
  h.account = 1;
  await act(async () => { root = create(createElement(SellerSource, { wish, seller })); });
});
afterEach(async () => { await act(async () => root.unmount()); });

it("keeps the previous price and check date when the seller page is unclear", async () => {
  h.api.mockResolvedValueOnce(Response.json({ url: seller.url }));
  expect(h.open).not.toHaveBeenCalled();
  await press("QuietButton", "Check the price again");
  expect(words()).toContain("249.95 EUR");
  expect(words()).toContain("Checked on 2026-11-29");
  expect(root.root.find((n) => n.type as unknown === "ErrorLine").props.children).toContain("Your saved price is unchanged.");
  expect(h.api.mock.calls).toEqual([[path, { method: "POST" }]]);
  const photo = root.root.findAllByProps({ accessibilityRole: "link" })[1];
  await act(async () => photo!.props.onPress());
  expect(h.open).toHaveBeenCalledOnce();
  expect(h.open).toHaveBeenCalledWith(seller.photoUrl);
});

it("previews the new exact price, guards double taps and updates only upon confirmation", async () => {
  let resolve!: (response: Response) => void;
  h.api.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await act(async () => {
    const start = button("QuietButton", "Check the price again").onPress;
    start();
    start();
  });
  expect(h.api).toHaveBeenCalledTimes(1);
  await act(async () => resolve(Response.json(preview)));
  expect(words()).toContain("Saved upfront: 299.94 USD");
  expect(words()).toContain("235.95 EUR");
  expect(words()).toContain("Checked on 2026-11-30");
  await press("QuietButton", "Keep saved price");
  expect(h.api).toHaveBeenCalledTimes(1);
  h.api.mockResolvedValueOnce(Response.json(preview));
  h.api.mockResolvedValueOnce(Response.json({ wish: {} }));
  await press("QuietButton", "Check the price again");
  await press("PrimaryButton", "Use the new price");
  expect(h.api).toHaveBeenLastCalledWith(path, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: '{"confirmation":"recheck-token"}' });
  expect(h.reload).toHaveBeenCalledOnce();
});

it("discards the late preview from a changed account", async () => {
  let resolve!: (response: Response) => void;
  h.api.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await act(async () => { button("QuietButton", "Check the price again").onPress(); });
  h.account++;
  await act(async () => resolve(Response.json(preview)));
  expect(words()).not.toContain("235.95 EUR");
  expect(h.api).toHaveBeenCalledTimes(1);
  expect(h.reload).not.toHaveBeenCalled();
});
