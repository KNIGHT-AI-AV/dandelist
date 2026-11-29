import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
it("MG0197 both native Apple sign-in and link forward the sheet authorization code when supplied", () => {
  const source = readFileSync(resolve(__dirname, "auth.tsx"), "utf8");
  expect(source.match(/credential\.authorizationCode \? \{ authorizationCode: credential\.authorizationCode \}/g)).toHaveLength(2);
});
