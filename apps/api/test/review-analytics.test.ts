import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ capture: vi.fn(), exception: vi.fn() }));
vi.mock("posthog-node", () => ({
  PostHog: class { capture = h.capture; captureException = h.exception; },
}));

it("keeps review errors and events out even during asynchronous work beside a production request", async () => {
  vi.stubEnv("VITEST", "");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POSTHOG_OFF", "");
  try {
    const { withoutAnalytics, captureServerEvent, serverError } = await import("../src/analytics");
    await Promise.all([
      withoutAnalytics(async () => {
        await new Promise(resolve => setImmediate(resolve));
        captureServerEvent({ distinctId: "reviewer", event: "help_requested" });
        serverError(new Error("review"), "reviewer");
      }),
      Promise.resolve().then(() => {
        captureServerEvent({ distinctId: "buyer", event: "help_requested" });
        serverError(new Error("production"), "buyer");
      }),
    ]);
    expect(h.capture.mock.calls).toEqual([[{ distinctId: "buyer", event: "help_requested" }]]);
    expect(h.exception).toHaveBeenCalledTimes(1);
    expect(h.exception).toHaveBeenCalledWith(new Error("production"), "buyer", {});
  } finally {
    vi.unstubAllEnvs();
  }
});
