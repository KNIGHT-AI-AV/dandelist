import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { PrimaryButton, QuietButton } from "../components/lux";
import { MembershipStoreOptions } from "../components/native-first";
import { useAuth } from "../lib/auth";
import { MAIN } from "../lib/landmark";
import { useMembershipUI } from "../lib/membership/ui";
import { copy } from "../lib/membership/words";
import { space, type, usePalette } from "../lib/theme";

export default function MembershipPage() {
  const ui = useMembershipUI();
  const { status } = useAuth();
  const p = usePalette();
  const asked = useRef(false);
  const [failed, setFailed] = useState(false);

  async function showMembership() {
    setFailed(false);
    if (!await ui.open()) setFailed(true);
  }

  useEffect(() => {
    if (!ui.value || ui.revalidating || asked.current) return;
    asked.current = true;
    if (Platform.OS === "web") void showMembership();
    else void ui.open();
  }, [ui.value, ui.revalidating]);

  if (Platform.OS !== "web") return null;

  return (
    <ScrollView {...MAIN} style={{ flex: 1, backgroundColor: p.bg }}
      contentContainerStyle={{ padding: space[24], paddingTop: space[48] }}>
      <View style={{ width: "100%", maxWidth: 520, alignSelf: "center", gap: space[16] }}>
        <Text accessibilityRole="header" style={[type.title1, { color: p.ink }]}>{copy.membership}</Text>
        {!ui.value || ui.value.tier === "free" ? <>
          <Text style={[type.title2, { color: p.ink }]}>{copy.webPlanPrice}</Text>
          <Text style={[type.body, { color: p.ink2 }]}>{copy.webPlanSummary}</Text>
        </> : null}
        {status === "signedOut" ? (
          <PrimaryButton label="Sign in to see your plan" onPress={() => router.push({ pathname: "/sign-in", params: { membership: "1" } })} />
        ) : status === "signedIn" && ui.value ? (
          <PrimaryButton label={copy.seeMembership} busy={ui.revalidating} onPress={() => void showMembership()} />
        ) : null}
        {failed || status === "signedIn" && ui.status === "error" ? (
          <>
            <Text accessibilityLiveRegion="polite" style={{ color: p.ink2 }}>{copy.webPlanCheckFailed}</Text>
            {!ui.value ? <QuietButton label={copy.retry} onPress={() => {
              setFailed(false);
              asked.current = false;
              void ui.refresh();
            }} /> : null}
          </>
        ) : status === "signedIn" && ui.status === "off" ? (
          <Text style={{ color: p.ink2 }}>{copy.webPlanUnavailable}</Text>
        ) : null}
        <MembershipStoreOptions />
        <QuietButton label={status === "signedIn" ? "Back to your list" : "Back to Dandelist"}
          onPress={() => router.replace(status === "signedIn" ? "/wishes" : "/")} />
      </View>
    </ScrollView>
  );
}
