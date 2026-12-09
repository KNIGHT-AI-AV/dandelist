import { useEffect, useRef } from "react";
import { Animated, Easing } from "react-native";
import { popSteps, shakeSteps, type Step } from "./feedback";
import { haptic, native, useReducedMotion } from "./motion";

const play = (value: Animated.Value, steps: Step[]) =>
  Animated.sequence(steps.map((s) => Animated.timing(value, { toValue: s.to, duration: s.ms, easing: Easing.out(Easing.quad), useNativeDriver: native }))).start();

/**
 * A short horizontal shake whenever `trigger` becomes a new truthy value (an error's words appearing or changing), with
 * the error haptic on phones. Returns the translateX to put on the view beside the words; with reduce motion it never
 * moves, and the words alone say what went wrong.
 */
export function useShake(trigger: unknown): Animated.Value {
  const x = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();
  const last = useRef<unknown>(null);
  useEffect(() => {
    if (!trigger || trigger === last.current) {
      last.current = trigger || null;
      return;
    }
    last.current = trigger;
    haptic.error();
    if (reduced) return;
    x.setValue(0);
    play(x, shakeSteps(false));
  }, [trigger, reduced, x]);
  return x;
}

/** A heart's pop: call `pop()` when a save lands. Returns the scale to put on the heart; reduce motion keeps it still. */
export function usePop(): { scale: Animated.Value; pop(): void } {
  const scale = useRef(new Animated.Value(1)).current;
  const reduced = useReducedMotion();
  return {
    scale,
    pop() {
      haptic.success();
      if (reduced) return;
      scale.setValue(1);
      play(scale, popSteps(false));
    },
  };
}
