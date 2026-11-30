import { describe, expect, it } from "vitest";
import { validateUpdateFeed } from "./validate-update-feed.mjs";

const previews = {
  ios: { build: 53, url: "https://testflight.apple.com/join/preview" },
  android: { build: 29, url: "https://example.com/preview.apk" },
};

describe("publishing latest.json", () => {
  it("keeps the existing preview-only feed valid when stores are pending", () => {
    expect(() => validateUpdateFeed(previews)).not.toThrow();
  });

  it.each([
    ["ios", "https://apps.apple.com/us/app/other/id123"],
    ["android", "https://play.google.com/apps/testing/com.knightaiav.dandelist"],
    ["android", "https://play.google.com/store/apps/details?id=com.knightaiav.dandelist&id=other.app"],
  ] as const)("rejects a misdirected %s store entry before publication", (os, url) => {
    const attempted = { ...previews, [os]: { ...previews[os], store: { build: 58, minBuild: 55, url } } };
    expect(() => validateUpdateFeed(attempted)).toThrow(`public/latest.json: ${os}.store`);
  });

  it("accepts both exact Dandelist retail listings, including region and attribution", () => {
    expect(() => validateUpdateFeed({
      ios: { ...previews.ios, store: {
        build: 58, url: "https://apps.apple.com/us/app/dandelist/id6827360772",
      } },
      android: { ...previews.android, store: {
        build: 41, url: "https://play.google.com/store/apps/details?id=com.knightaiav.dandelist&hl=en",
      } },
    })).not.toThrow();
  });
});
