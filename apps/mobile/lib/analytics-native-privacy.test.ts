import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("posthog-react-native", () => ({ default: class { constructor(...args: unknown[]) { h.init(...args); } }, PostHogProvider: () => null }));
vi.mock("expo-router", () => ({ usePathname: () => "/" }));
vi.mock("./auth", () => ({ useAuth: () => ({ status: "signedOut" }) }));
beforeEach(() => { vi.resetModules(); vi.stubGlobal("__DEV__", false); h.init.mockClear(); });

it("MG0197 replay init masks every text, input, image and sandboxed view without logs or network capture", async () => {
  await import("./analytics.native");
  expect(h.init).toHaveBeenCalledOnce();
  expect(h.init.mock.calls[0]![1]).toMatchObject({
    enableSessionReplay: true,
    sessionReplayConfig: { maskAllTextInputs: true, maskAllImages: true, maskAllSandboxedViews: true, captureLog: false, captureNetworkTelemetry: false },
  });
});
