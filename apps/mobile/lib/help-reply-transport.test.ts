import { expect, it, vi } from "vitest";
vi.mock("expo-application", () => ({}));
vi.mock("react-native", () => ({ Dimensions: {}, Platform: {} }));
vi.mock("./analytics", () => ({ analytics: { sessionId: () => undefined } }));
vi.mock("./auth", () => ({ SignInChanged: class extends Error {} }));
import { sendHelp } from "./help";
it("MG0197 Help transport includes the selected reply only for reply reports", async () => {
  const bodies: unknown[] = [];
  const api = vi.fn(async (_path: string, init?: RequestInit) => { bodies.push(JSON.parse(init!.body as string)); return new Response(JSON.stringify({ id: "id", code: "CODE" })); });
  const reply = { id: "f2", sessionId: null, text: "Synthetic assistant reply" };
  await sendHelp(api, { route: "/wishes" }, null, "key", reply);
  await sendHelp(api, { route: "/wishes" }, null, "key");
  expect(bodies).toEqual([{ key: "key", state: { route: "/wishes" }, reply }, { key: "key", state: { route: "/wishes" } }]);
});
