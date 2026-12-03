import { Platform, Pressable, Text } from "react-native";
import { useMembershipUI } from "../../lib/membership/ui";
import { copy, words } from "../../lib/membership/words";
import { radius, type, usePalette } from "../../lib/theme";

export function useWebPillVisible() {
  const { value } = useMembershipUI();
  return Platform.OS === "web" && !!value && value.tier !== "member";
}

export function WebPill() {
  const ui = useMembershipUI();
  const p = usePalette();
  const visible = useWebPillVisible();
  if (!visible) return null;

  const trial = ui.value?.tier === "trial";
  const end = ui.value?.billing?.trialEndsAt;
  const label = trial && end
    ? words(copy.trialDays, { days: Math.max(0, Math.ceil((Date.parse(end) - Date.now()) / 86400000)) })
    : trial ? copy.trial : copy.membership;

  return (
    <Pressable accessibilityRole="button" onPress={() => void ui.open()} style={{
      minHeight: 44, maxWidth: "100%", paddingHorizontal: 12, justifyContent: "center",
      borderRadius: radius.pill, borderWidth: 1, borderColor: p.line,
    }}>
      <Text style={[type.footnote, { color: p.membershipInk }]}>{label}</Text>
    </Pressable>
  );
}
