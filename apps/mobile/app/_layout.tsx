// First, so every later read of the window, a measure or a gesture is in the page's units on a zoomed web page.
import "../lib/viewport";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavigationTheme } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ConsentGate } from "../components/consent-gate";
import { Reminders } from "../components/home/reminders";
import { UpdatePrompt } from "../components/update-prompt";
import { HelpHost } from "../components/help";
import { AccountConsentProvider } from "../lib/account-consent";
import { AnalyticsProvider } from "../lib/analytics";
import { keepLogs } from "../lib/help";
import { AuthProvider } from "../lib/auth";
import { CurrencyProvider } from "../lib/currency";
import { useAppFonts } from "../lib/fonts";
import { ThemeProvider, usePalette } from "../lib/theme";
import { WishProvider } from "../lib/wishes";
import { MembershipProvider } from "../lib/membership/provider";

// The last errors and warnings, kept for a help report (lib/help.ts).
keepLogs();

export default function RootLayout() {
  return (
    <ThemeProvider>
      <Root />
    </ThemeProvider>
  );
}

function Root() {
  const p = usePalette();
  const [loaded, error] = useAppFonts();
  // Hold the first frame until the type is ready (or failed, in which case system fonts take over).
  if (!loaded && !error) return <View style={{ flex: 1, backgroundColor: p.bg }} />;
  return (
    <SafeAreaProvider>
      <AuthProvider>
        {/* The signed-in account's AI consent, read from the account at each sign-in (lib/account-consent.tsx). Until its
            yes is saved, the gate shows only the consent and legal pages: nothing below it mounts, so nothing below it
            can send anything (the owner, 2026-11-06). */}
        <AccountConsentProvider>
        <ConsentGate>
        <AnalyticsProvider>
        <CurrencyProvider>
          <WishProvider>
            <MembershipProvider>
            <StatusBar style={p.scheme === "dark" ? "light" : "dark"} />
            {/* The phone's own notifications, planned on every open (off for now: lib/notifications.ts). */}
            <Reminders />
            {/* "A new version is out", from latest.json, once the home is calm (lib/update-core.ts). */}
            <UpdatePrompt />
            {/* The help sheet the bar's help button and Settings open (components/help.tsx). */}
            <HelpHost />
            {/* Navigation paints its own background between screens; without this it is React Navigation's light grey
                (#F2F2F2), which Taste Engine found on the live site. */}
            <NavigationTheme value={{ ...(p.scheme === "dark" ? DarkTheme : DefaultTheme), colors: { ...(p.scheme === "dark" ? DarkTheme : DefaultTheme).colors, background: p.bg, card: p.bg, text: p.ink, border: p.hair, primary: p.accent } }}>
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: p.bg } }}>
              {/* The detail grows out of its card over the list, so the list stays underneath (UI audit P1-17). */}
              <Stack.Screen name="wishes/[id]" options={{ presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }} />
            </Stack>
            </NavigationTheme>
            </MembershipProvider>
          </WishProvider>
        </CurrencyProvider>
        </AnalyticsProvider>
        </ConsentGate>
        </AccountConsentProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
