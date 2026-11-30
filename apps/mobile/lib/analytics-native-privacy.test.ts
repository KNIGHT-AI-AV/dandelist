import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  init: vi.fn(), capture: vi.fn(), screen: vi.fn(), captureException: vi.fn(), identify: vi.fn(), reset: vi.fn(),
  optIn: vi.fn(async () => undefined), optOut: vi.fn(async () => undefined), start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined), isActive: vi.fn(async () => false), register: vi.fn(),
  nativeStop: vi.fn(async () => undefined), nativeOptOut: vi.fn(async (_out: boolean) => undefined),
  auth: { status: "loading" as string, user: null as { id: string; analyticsOptOut?: true } | null },
  account: null as string | null,
}));
vi.mock("posthog-react-native", () => ({ default: class {
  constructor(...args: unknown[]) { h.init(...args); }
  capture = h.capture;
  screen = h.screen;
  captureException = h.captureException;
  identify = h.identify;
  reset = h.reset;
  optIn = h.optIn;
  optOut = h.optOut;
  startSessionRecording = h.start;
  stopSessionRecording = h.stop;
  getSessionId = () => "synthetic-session";
}, PostHogProvider: () => null }));
vi.mock("@posthog/react-native-plugin", () => ({
  stopRecording: h.nativeStop, setOptOut: h.nativeOptOut, isEnabled: h.isActive,
}));
vi.mock("expo-router", () => ({ usePathname: () => "/wishes" }));
vi.mock("./auth", () => ({ useAuth: () => h.auth, currentAnalyticsAccount: () => h.account, registerReviewAnalyticsBoundary: h.register }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useEffect: (run: () => void) => run(),
}));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("__DEV__", false);
  h.account = null;
  h.auth = { status: "loading", user: null };
  h.isActive.mockResolvedValue(false);
});

it("drops events before auth while retaining ordinary persisted analytics and masked recording options", async () => {
  const { AnalyticsProvider, analytics } = await import("./analytics.native");
  AnalyticsProvider({ children: null });
  analytics.capture("queued-before-login");
  analytics.error(Error("pending"));
  expect(h.init).toHaveBeenCalledOnce();
  expect(h.init.mock.calls[0]![1]).toMatchObject({
    persistence: "file", defaultOptIn: false, enableSessionReplay: false,
    sessionReplayConfig: { maskAllTextInputs: true, maskAllImages: true, maskAllSandboxedViews: true },
    capturePushNotificationSubscriptions: false, capturePushNotificationOpened: false,
    captureAppLifecycleEvents: true,
  });
  expect(h.capture).not.toHaveBeenCalled();
  expect(h.captureException).not.toHaveBeenCalled();
  expect(h.screen).not.toHaveBeenCalled();
  expect(h.start).not.toHaveBeenCalled();
  expect(h.init.mock.calls[0]![1].before_send({ event: "$autocapture" })).toBeNull();
});

it("stops native recording and opts out before reviewer adoption, then restores ordinary analytics", async () => {
  const { AnalyticsProvider, analytics } = await import("./analytics.native");
  const gate = h.init.mock.calls[0]![1].before_send;
  const event = { event: "$autocapture" };
  h.account = "first-buyer";
  h.auth = { status: "signedIn", user: { id: h.account } };
  AnalyticsProvider({ children: null });
  await vi.waitFor(() => expect(h.identify).toHaveBeenCalledWith("first-buyer"));
  expect(gate(event)).toBe(event);
  expect(h.screen).toHaveBeenCalledWith("/wishes");
  expect(h.start).toHaveBeenCalled();
  expect(gate({ event: "Application Opened", properties: { url: "dandelist://auth?ticket=synthetic", other: 1 } }))
    .toEqual({ event: "Application Opened", properties: { other: 1 } });

  h.account = null;
  expect(gate(event)).toBeNull();
  analytics.capture("during-switch");
  await h.register.mock.calls[0]![0]();
  expect(h.stop.mock.invocationCallOrder.at(-1)).toBeLessThan(h.optOut.mock.invocationCallOrder[0]!);
  expect(h.nativeStop.mock.invocationCallOrder[0]).toBeLessThan(h.nativeOptOut.mock.invocationCallOrder[0]!);
  expect(h.nativeOptOut).toHaveBeenCalledWith(true);
  expect(h.isActive).toHaveBeenCalled();
  h.auth = { status: "signedIn", user: { id: "reviewer", analyticsOptOut: true } };
  AnalyticsProvider({ children: null });
  expect(h.identify).toHaveBeenCalledTimes(1);
  expect(gate(event)).toBeNull();
  expect(analytics.sessionId()).toBeUndefined();
  expect(h.capture).not.toHaveBeenCalled();

  h.account = "second-buyer";
  expect(gate(event)).toBeNull();
  h.auth = { status: "signedIn", user: { id: h.account } };
  AnalyticsProvider({ children: null });
  await vi.waitFor(() => expect(h.identify).toHaveBeenLastCalledWith("second-buyer"));
  analytics.capture("ordinary");
  expect(h.capture).toHaveBeenCalledTimes(1);
  expect(h.capture).toHaveBeenCalledWith("ordinary", undefined);
  expect(gate(event)).toBe(event);
});

it("refuses to resolve the protected review transition while native replay reports active", async () => {
  await import("./analytics.native");
  h.isActive.mockResolvedValue(true);
  await expect(h.register.mock.calls[0]![0]()).rejects.toThrow(/could not stop session recording/);
});

it("surfaces a bridge failure before adopting the review session", async () => {
  await import("./analytics.native");
  h.nativeStop.mockRejectedValueOnce(new Error("bridge failure"));
  await expect(h.register.mock.calls[0]![0]()).rejects.toThrow(/bridge failure/);
});
