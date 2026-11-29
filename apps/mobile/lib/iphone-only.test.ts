import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
it("MG0197 targets iPhone only", () => {
  const config = JSON.parse(readFileSync(resolve(__dirname, "../app.json"), "utf8"));
  expect(config.expo.ios.supportsTablet).toBe(false);
});
