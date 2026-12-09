import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { COPIED_MS } from "../lib/feedback";
import { haptic, native, useReducedMotion, usePress } from "../lib/motion";
import { type, usePalette } from "../lib/theme";
import { Icon } from "./lux";

/**
 * Copy with feedback (button patterns #7): the label becomes "Copied" with a check for about 1.5 s, then comes back.
 * The change is announced politely. `write` puts the text on the clipboard and rejects when it can't.
 */
export function CopyButton({ value, write, style }: { value: string; write(text: string): Promise<void>; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  const press = usePress(0.97);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () =>
    void write(value).then(
      () => {
        haptic.success();
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      },
      () => setCopied(false),
    );
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? "Copied" : "Copy"} onPress={copy} onPressIn={press.onPressIn} onPressOut={press.onPressOut} hitSlop={6} style={style}>
      <Animated.View accessibilityLiveRegion="polite" style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, transform: [{ scale: press.scale }] }}>
        {copied ? <Icon name="check" size={15} color={p.accent} /> : null}
        <Text style={[type.label, { color: copied ? p.accent : p.ink2 }]}>{copied ? "Copied" : "Copy"}</Text>
      </Animated.View>
    </Pressable>
  );
}

const TRACK = { width: 51, height: 31 };
const THUMB = 27;
const TRAVEL = TRACK.width - THUMB - 4;
/** A spring with a little overshoot, so the thumb lands with a bounce (button patterns #10). */
const BOUNCE = { stiffness: 320, damping: 16, mass: 1 };

/** The settings switch: a thumb that springs across with a small bounce. Reduce motion moves it at once. */
export function SpringSwitch({ value, onValueChange, accessibilityLabel }: { value: boolean; onValueChange(next: boolean): void; accessibilityLabel: string }) {
  const p = usePalette();
  const reduced = useReducedMotion();
  const x = useRef(new Animated.Value(value ? TRAVEL : 0)).current;
  useEffect(() => {
    if (reduced) return x.setValue(value ? TRAVEL : 0);
    Animated.spring(x, { toValue: value ? TRAVEL : 0, ...BOUNCE, useNativeDriver: native }).start();
  }, [value, reduced, x]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      onPress={() => {
        haptic.select();
        onValueChange(!value);
      }}
      hitSlop={6}
      style={{ minHeight: 44, minWidth: 44, justifyContent: "center" }}
    >
      <View style={{ ...TRACK, borderRadius: TRACK.height / 2, backgroundColor: value ? p.accent : p.track, justifyContent: "center" }}>
        <Animated.View
          style={{
            width: THUMB,
            height: THUMB,
            borderRadius: THUMB / 2,
            marginLeft: 2,
            backgroundColor: "#FFFFFF",
            shadowColor: "#000",
            shadowOpacity: 0.18,
            shadowRadius: 3,
            shadowOffset: { width: 0, height: 2 },
            transform: [{ translateX: x }],
          }}
        />
      </View>
    </Pressable>
  );
}
