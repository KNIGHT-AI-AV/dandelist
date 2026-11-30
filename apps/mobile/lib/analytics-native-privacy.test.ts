import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  init: vi.fn(), capture: vi.fn(), screen: vi.fn(), captureException: vi.fn(), identify: vi.fn(), reset: vi.fn(),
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
}, PostHogProvider: () => null }));
vi.mock("expo-router", () => ({ usePathname: () => "/wishes" }));
vi.mock("./auth", () => ({ useAuth: () => h.auth, currentAnalyticsAccount: () => h.account }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useLayoutEffect: (run: () => void) => run(),
  useEffect: (run: () => void) => run(),
}));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("__DEV__", false);
  h.account = null;
  h.auth = { status: "loading", user: null };
});

it("drops events before auth and leaves native replay and persistent queues disabled", async () => {
  const { AnalyticsProvider, analytics } = await import("./analytics.native");
  AnalyticsProvider({ children: null });
  analytics.capture("queued-before-login");
  analytics.error(Error("pending"));
  expect(h.init).toHaveBeenCalledOnce();
  expect(h.init.mock.calls[0]![1]).toMatchObject({
    persistence: "memory", enableSessionReplay: false,
    capturePushNotificationSubscriptions: false, capturePushNotificationOpened: false,
    captureAppLifecycleEvents: false,
  });
  expect(h.capture).not.toHaveBeenCalled();
  expect(h.captureException).not.toHaveBeenCalled();
  expect(h.screen).not.toHaveBeenCalled();
  expect(h.init.mock.calls[0]![1].before_send({ event: "$autocapture" })).toBeNull();
});

it("opts out the server-selected account before React rerenders and resumes only for a verified ordinary account", async () => {
  const { AnalyticsProvider, analytics } = await import("./analytics.native");
  const gate = h.init.mock.calls[0]![1].before_send;
  const event = { event: "$autocapture" };
  h.account = "first-buyer";
  h.auth = { status: "signedIn", user: { id: h.account } };
  AnalyticsProvider({ children: null });
  expect(h.identify).toHaveBeenCalledWith("first-buyer");
  expect(gate(event)).toBe(event);
  expect(h.screen).toHaveBeenCalledWith("/wishes");

  h.account = null;
  expect(gate(event)).toBeNull();
  analytics.capture("during-switch");
  h.auth = { status: "signedIn", user: { id: "reviewer", analyticsOptOut: true } };
  AnalyticsProvider({ children: null });
  expect(h.reset).toHaveBeenCalledTimes(1);
  expect(h.identify).toHaveBeenCalledTimes(1);
  expect(gate(event)).toBeNull();
  expect(analytics.sessionId()).toBeUndefined();
  expect(h.capture).not.toHaveBeenCalled();

  h.account = "second-buyer";
  expect(gate(event)).toBeNull();
  h.auth = { status: "signedIn", user: { id: h.account } };
  AnalyticsProvider({ children: null });
  analytics.capture("ordinary");
  expect(h.identify).toHaveBeenLastCalledWith("second-buyer");
  expect(h.capture).toHaveBeenCalledTimes(1);
  expect(h.capture).toHaveBeenCalledWith("ordinary", undefined);
  expect(gate(event)).toBe(event);
});
