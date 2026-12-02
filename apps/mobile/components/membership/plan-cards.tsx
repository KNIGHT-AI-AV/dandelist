import { Text, View, useWindowDimensions } from "react-native";
import { copy } from "../../lib/membership/words";
import { radius, type, usePalette } from "../../lib/theme";
import { Odometer } from "../odometer";

export function MonthlyPlanCard() {
  const palette = usePalette();
  const { fontScale } = useWindowDimensions();
  const price = copy.monthPrice.split(" / ")[0]!;
  const spoken = copy.monthPriceSpoken;
  return (
    <View testID="plan-monthly" style={{ borderRadius: radius.control, borderWidth: 1.5, borderColor: palette.membershipAction, padding: 12, gap: 12 }}>
      <Text style={[type.label, { color: palette.membershipInk }]}>{copy.monthly}</Text>
      <View testID="billed-price-monthly" accessible accessibilityLabel={spoken}>
        {fontScale > 1.1
          ? <Text testID="rendered-price" accessibilityLabel={spoken} style={[type.title2, { color: palette.membershipInk }]}>{price}</Text>
          : <Odometer cents={999} format={() => price} size={type.title2.fontSize} family="bodoni" rollOnMount="ui" announce={() => spoken} />}
        <Text style={[type.footnote, { color: palette.membershipMuted }]}>{copy.monthPrice}</Text>
      </View>
    </View>
  );
}
