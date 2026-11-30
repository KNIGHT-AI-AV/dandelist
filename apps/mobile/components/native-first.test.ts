import { describe, expect, it, vi } from "vitest";
import { parseLatest } from "../lib/update-core";
import { publicStoreLinks } from "./native-first.web";

vi.mock("../lib/theme", () => ({ fonts: {}, space: {} }));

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
