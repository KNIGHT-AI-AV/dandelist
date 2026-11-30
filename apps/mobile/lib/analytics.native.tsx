import { usePathname } from "expo-router";
import PostHog, { PostHogProvider } from "posthog-react-native";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { POSTHOG_HOST, POSTHOG_TOKEN, type Analytics } from "./analytics-config";
import { currentAnalyticsAccount, useAuth } from "./auth";

let identified: string | null = null;
const mayCapture = () => identified !== null && currentAnalyticsAccount() === identified;

const client = new PostHog(POSTHOG_TOKEN, {
  host: POSTHOG_HOST,
  personProfiles: "identified_only",
  persistence: "memory",
  // Native recording and push callbacks can bypass the synchronous JS capture gate.
  enableSessionReplay: false,
  capturePushNotificationOpened: false,
  capturePushNotificationSubscriptions: false,
  rageClickConfig: { enabled: false },
  errorTracking: {
    autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: [], nativeCrashes: false },
    exceptionSteps: { enabled: false },
  },
  // The SDK's automatic open event can resolve a deep-link URL after the account has changed.
  captureAppLifecycleEvents: false,
  before_send: event => mayCapture() ? event : null,
  disabled: __DEV__,
});

export const analytics: Analytics = {
  capture: (event, props) => { if (mayCapture()) client.capture(event, props as never); },
  screen: name => { if (mayCapture()) client.screen(name); },
  error: (e, props) => { if (mayCapture()) client.captureException(e instanceof Error ? e : new Error(String(e)), props as never); },
  sessionId: () => undefined,
};

export function AnalyticsProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const account = status === "signedIn" && user?.analyticsOptOut !== true ? user?.id ?? null : null;
  const path = usePathname();
  useLayoutEffect(() => {
    if (identified === account) return;
    if (identified !== null) client.reset();
    identified = account;
    if (account !== null) client.identify(account);
  }, [account]);
  useEffect(() => {
    if (!/^\/auth(\/|$)/.test(path || "/")) analytics.screen(path || "/");
  }, [account, path]);

  // The synchronous SDK hook also guards already-captured handler references during React transitions.
  return (
    <PostHogProvider client={client} autocapture={account === null ? false : { captureScreens: false, captureTouches: true, propsToCapture: ["testID"] }}>
      {children}
    </PostHogProvider>
  );
}
