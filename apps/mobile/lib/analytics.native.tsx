import { isEnabled as nativeReplayActive, setOptOut as setNativeOptOut, stopRecording as stopNativeRecording } from "@posthog/react-native-plugin";
import { usePathname } from "expo-router";
import PostHog, { PostHogProvider } from "posthog-react-native";
import { useEffect, type ReactNode } from "react";
import { POSTHOG_HOST, POSTHOG_TOKEN, type Analytics } from "./analytics-config";
import { currentAnalyticsAccount, registerReviewAnalyticsBoundary, useAuth } from "./auth";

let identified: string | null = null;
let privatePage = true;
let recordingWork: Promise<void> = Promise.resolve();
const mayCapture = () => !privatePage && identified !== null && currentAnalyticsAccount() === identified;

const client = new PostHog(POSTHOG_TOKEN, {
  host: POSTHOG_HOST,
  personProfiles: "identified_only",
  defaultOptIn: false,
  persistence: "file",
  // Startup cannot know which account will restore. The app starts replay on an ordinary session.
  enableSessionReplay: false,
  sessionReplayConfig: { maskAllTextInputs: true, maskAllImages: true, maskAllSandboxedViews: true, captureLog: false, captureNetworkTelemetry: false },
  capturePushNotificationOpened: false,
  capturePushNotificationSubscriptions: false,
  errorTracking: { autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: [], nativeCrashes: false } },
  captureAppLifecycleEvents: true,
  before_send: event => {
    if (!mayCapture()) return null;
    if (event?.event === "Application Opened" && event.properties) {
      // The automatic lifecycle event can resolve an auth deep link after the account switched.
      const { url: _url, ...properties } = event.properties;
      return { ...event, properties };
    }
    return event;
  },
  disabled: __DEV__,
});

function serializeRecording(work: () => Promise<void>): Promise<void> {
  const queued = recordingWork.catch(() => undefined).then(work);
  recordingWork = queued;
  return queued;
}

registerReviewAnalyticsBoundary(() => serializeRecording(async () => {
  if (__DEV__) return;
  await client.stopSessionRecording();
  await client.optOut();
  // The JS SDK catches bridge failures, and optOut does not await its native propagation.
  await stopNativeRecording();
  await setNativeOptOut(true);
  if (await nativeReplayActive()) throw new Error("The app could not stop session recording. Please try signing in again.");
  identified = null;
}));

export const analytics: Analytics = {
  capture: (event, props) => { if (mayCapture()) client.capture(event, props as never); },
  screen: name => { if (mayCapture()) client.screen(name); },
  error: (e, props) => { if (mayCapture()) client.captureException(e instanceof Error ? e : new Error(String(e)), props as never); },
  sessionId: () => mayCapture() ? client.getSessionId() || undefined : undefined,
};

export function AnalyticsProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const account = status === "signedIn" && user?.analyticsOptOut !== true ? user?.id ?? null : null;
  const path = usePathname();
  useEffect(() => {
    const nextPath = path || "/";
    privatePage = /^\/auth(\/|$)/.test(nextPath);
    let current = true;
    void serializeRecording(async () => {
      if (__DEV__ || !current) return;
      if (account === null || privatePage || currentAnalyticsAccount() !== account) {
        await client.stopSessionRecording();
        return;
      }
      if (identified !== account) {
        client.reset();
        await client.optIn();
        if (!current || currentAnalyticsAccount() !== account) return;
        identified = account;
        client.identify(account);
      }
      await client.startSessionRecording();
      if (current) analytics.screen(nextPath);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [account, path]);

  // The synchronous SDK hook also guards already-captured handler references during React transitions.
  return (
    <PostHogProvider client={client} autocapture={account === null ? false : { captureScreens: false, captureTouches: true, propsToCapture: ["testID"] }}>
      {children}
    </PostHogProvider>
  );
}
