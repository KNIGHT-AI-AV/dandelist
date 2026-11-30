import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { expect, it } from "vitest";
import copy from "./retail-copy.json";
import receipt from "../../../../docs/native-retail-copy-receipt.json";

it("pins all advertised native terms to the existing literal Copy Output receipt", () => {
  const raw = readFileSync(new URL("./retail-copy.json", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const { status, ...values } = copy;
  expect(status).toBe("CLEANED");
  expect(Object.keys(values)).toEqual(receipt.keys);
  expect(createHash("sha256").update(raw).digest("hex")).toBe(receipt.sha256);
});
