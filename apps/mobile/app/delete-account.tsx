import { Redirect, router } from "expo-router";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DeleteAccount } from "../components/settings/delete-account";
import { useAuth } from "../lib/auth";
import { MAIN } from "../lib/landmark";
import { space, usePalette } from "../lib/theme";

/** Account management sends nothing to AI, and remains available without accepting AI consent. */
export default function DeleteAccountPage() {
  const auth = useAuth();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  if (auth.status !== "signedIn") return <Redirect href="/" />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.bg }} contentContainerStyle={{ flexGrow: 1, justifyContent: "center", paddingHorizontal: space[24], paddingTop: insets.top + space[24], paddingBottom: insets.bottom + space[24] }} {...MAIN}>
      <DeleteAccount onCancel={() => router.replace("/consent")} />
    </ScrollView>
  );
}
