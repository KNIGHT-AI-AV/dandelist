import { recurringBreakdown } from "@dandelist/cost";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Animated, Platform, Pressable, Text, View, type AccessibilityActionEvent } from "react-native";
import { useMoney } from "../../lib/currency";
import { ease, native, spring, usePress, useReducedMotion } from "../../lib/motion";
import { isSimilarPhoto, SIMILAR, SIMILAR_SPOKEN } from "../../lib/photo-credit";
import { layout, space, type, usePalette } from "../../lib/theme";
import type { Wish } from "../../lib/wishes";
import { TIER_LABEL } from "../../lib/words";
import { isPriceless, priceWords } from "../../lib/worth";
import type { Rect } from "../../lib/zoom";
import { Money, Photo, Shade } from "../lux";
import { CardLine } from "../list/card-line";
import { savedGlyph } from "../worth";
import { cardRanges, isReorder, listHeight, type CardGeometry } from "./card-metrics";
import { useMembershipTasks } from "../../lib/membership/ui";

const NO_SELECT = Platform.OS === "web" ? ({ userSelect: "none" } as object) : null;
/** The words over the photograph sit in this much of the card's foot. */
const FOOT = 150;
/** One more line in the foot, "A similar one" over a stand-in photo: its 18 pt line and the tight gap under it. */
const SIMILAR_LINE = 26;
/**
 * How long a touch rests on a card before it counts as a press (iOS scroll views wait 150 ms). A touch that turns into a
 * scroll inside this window never presses the card, so a scroll that starts on a photo doesn't make it dip and wobble.
 * A quick tap still opens the card: the press lands as the finger lifts.
 */
export const PRESS_DELAY = 130;
/** React Native names the wait `unstable_pressDelay`; React Native Web, `delayPressIn`. */
const PRESS_WAIT = { unstable_pressDelay: PRESS_DELAY, delayPressIn: PRESS_DELAY } as object;
/** The new order fading in after a re-sort. */
const RESORT_FADE = 240;

export interface CardHandlers {
  onOpen(w: Wish, at?: Rect): void;
  onQuick(w: Wish, at: Rect): void;
  onRemove(w: Wish): void;
}

interface CardProps extends CardHandlers {
  w: Wish;
  index: number;
  g: CardGeometry;
  scrollY: Animated.Value;
  listTop: number;
  focus: number;
  width: number;
  /** Arrived after the list first showed (a new wish, an undone removal): it fades in. */
  fresh: boolean;
  /** Glide to a new slot when cards above arrive or leave; false for a re-sort, which the whole list fades through. */
  glide: boolean;
}

/** What a screen reader says for a card. */
export function useCardLabel() {
  const money = useMoney();
  return (w: Wish) => `${w.name}, ${priceWords(w, money.format)}, ${TIER_LABEL[w.tier]}${isSimilarPhoto(w.details.agent?.media, w.details.agent?.imageUrl) ? `, ${SIMILAR_SPOKEN}` : ""}`;
}

function Card({ w, index, g, scrollY, listTop, focus, width, fresh, glide, onOpen, onQuick, onRemove }: CardProps) {
  const begin=useMembershipTasks().begin;
  const p = usePalette();
  const money = useMoney();
  const label = useCardLabel();
  const reduced = useReducedMotion();
  const press = usePress(0.985);
  const tall = g.rest + g.grow;
  const pitch = g.rest + g.gap;
  // A stand-in photo (another colour of the model, say) says so under the name, as its credit does on the wish's page.
  const similar = isSimilarPhoto(w.details.agent?.media, w.details.agent?.imageUrl);
  const foot = Math.min(FOOT + (similar ? SIMILAR_LINE : 0), g.rest);

  const ranges = useMemo(() => cardRanges(index, g, listTop, focus), [index, g, listTop, focus]);
  const open = useMemo(() => (reduced ? new Animated.Value(0) : scrollY.interpolate({ ...ranges.open, extrapolate: "clamp" })), [scrollY, ranges, reduced]);
  const push = useMemo(() => (reduced || !ranges.push ? 0 : scrollY.interpolate({ ...ranges.push, extrapolate: "clamp" })), [scrollY, ranges, reduced]);
  // The window: the full-height photograph squeezed by scaleY to the card's current height, the photograph inside
  // stretched back by the inverse, so it is cropped, never distorted. Its top edge stays put; it opens downward.
  const shape = useMemo(() => {
    const s = Animated.add(g.rest / tall, Animated.multiply(open, g.grow / tall));
    return { s, inverse: Animated.divide(1, s), top: Animated.multiply(Animated.add(open, -1), g.grow / 2), foot: Animated.add(g.rest - foot, Animated.multiply(open, g.grow)), middle: Animated.multiply(open, g.grow / 2) };
  }, [open, g, tall, foot]);

  // When cards above leave or come back, this one glides to its new slot from where it was. After a re-sort it goes
  // straight there: the list fades to the new order, so no card crosses another.
  const shift = useRef(new Animated.Value(0)).current;
  const was = useRef(index);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = index;
    if (!glide || reduced) {
      // A re-sort can leave this card at the same index while an earlier removal glide is still moving it.
      shift.stopAnimation();
      shift.setValue(0);
      return;
    }
    if (before === index) return;
    shift.setValue((before - index) * pitch);
    Animated.spring(shift, { toValue: 0, ...spring.settle, useNativeDriver: native }).start();
  }, [index, pitch, shift, glide, reduced]);
  const enter = useRef(new Animated.Value(fresh ? 0 : 1)).current;
  useEffect(() => {
    const release=begin("reveal");
    if(!fresh){release();return;}
    const animation=Animated.timing(enter, { toValue: 1, duration: 360, easing: ease.out, useNativeDriver: native });
    animation.start(({finished})=>{if(finished)release();});
    return()=>{animation.stop();release();};
  }, [fresh, enter,begin]);

  const windowRef = useRef<View>(null);
  const measure = (then: (at?: Rect) => void) => {
    if (!windowRef.current) return then();
    windowRef.current.measureInWindow((mx, my, mw, mh) => then({ x: mx, y: my, width: mw, height: mh }));
  };
  const quick = () => measure((at) => at && onQuick(w, at));
  const onAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === "remove") onRemove(w);
    else if (e.nativeEvent.actionName === "longpress") quick();
  };
  const web = Platform.OS === "web" ? { onContextMenu: (e: { preventDefault(): void }) => (e.preventDefault(), quick()) } : null;
  const monthly = recurringBreakdown([w.item]).perMonth;

  return (
    // On the web a slow drag would start selecting the card's words, and a selection ends the gesture; cards don't select.
    <Animated.View pointerEvents="box-none" style={[{ position: "absolute", top: index * pitch, left: 0, right: 0, height: tall, opacity: enter, transform: [{ translateY: shift }, { translateY: push }] }, NO_SELECT]}>
      <Animated.View pointerEvents="box-none" style={{ flex: 1, transform: [{ scale: press.scale }] }}>
        <Animated.View ref={windowRef} collapsable={false} pointerEvents="box-none" style={{ height: tall, overflow: "hidden", transform: [{ translateY: shape.top }, { scaleY: shape.s }] }}>
          <Animated.View pointerEvents="none" style={{ flex: 1, transform: [{ scaleY: shape.inverse }] }}>
            <Photo uri={w.details.agent?.imageUrl} glyph={savedGlyph(w, money.symbol)} />
          </Animated.View>
          {/* The clipped card owns press and hold. The surrounding page still owns sideways swipes. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label(w)}
            accessibilityActions={[{ name: "remove", label: "Remove" }, ...(Platform.OS === "android" ? [{ name: "longpress" }] : [])]}
            onAccessibilityAction={onAction}
            onPress={() => measure((at) => onOpen(w, at))}
            onLongPress={quick}
            onPressIn={press.onPressIn}
            onPressOut={press.onPressOut}
            {...PRESS_WAIT}
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
            {...web}
          />
        </Animated.View>
        <Animated.View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, height: foot, transform: [{ translateY: shape.foot }] }}>
          <Shade from={0.05} />
          <View style={{ position: "absolute", left: layout.cardPad, right: layout.cardPad, bottom: layout.cardPad, gap: layout.stack.tight }}>
            <Text style={[type.title2, { color: p.ink }]} numberOfLines={2}>
              {w.name}
            </Text>
            {/* Under the name, as the wish page's credit line says it, where the shade is dark enough to read. */}
            {similar ? <Text style={[type.figure, { color: p.ink2 }]}>{SIMILAR}</Text> : null}
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space[12] }}>
              <CardLine w={w} monthlyCents={monthly} />
              <View style={{ alignItems: "flex-end" }}>
                <Text style={[type.figure, { color: p.ink3, textTransform: "uppercase" }]}>{TIER_LABEL[w.tier]}</Text>
                {w.details.noPriceYet ? null : <Money cents={w.item.upfrontCents} priceless={isPriceless(w)} size="card" />}
              </View>
            </View>
          </View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/**
 * The wishes as full-width photographs, edge to edge, the one at the focus line opened up (owner, recording 03).
 * `scrollY` is the list's scroll offset on the native driver; `listTop` where the cards start in the scroll content;
 * `focus` the focus line's distance from the top of the visible area.
 */
export function GrowingCards({ wishes, g, scrollY, listTop, focus, width, ...handlers }: { wishes: Wish[]; g: CardGeometry; scrollY: Animated.Value; listTop: number; focus: number; width: number } & CardHandlers) {
  // Cards on screen when the list first showed don't fade in; any that arrive later do.
  const first = useRef<Set<string> | null>(null);
  if (first.current === null && wishes.length) first.current = new Set(wishes.map((w) => w.id));
  // A re-sort moves every card at once. Gliding them would slide each through its neighbours (measured: 240 px overlaps,
  // up to 19 crossings), so the cards go straight to their new slots and the list fades in once, before it paints.
  const reduced = useReducedMotion();
  const ids = wishes.map((w) => w.id);
  const order = ids.join(" ");
  const shown = useRef(ids);
  const resorted = isReorder(shown.current, ids);
  const fade = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = order ? order.split(" ") : [];
    if (reduced || !isReorder(before, shown.current)) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: RESORT_FADE, easing: ease.out, useNativeDriver: native }).start();
  }, [order, reduced, fade]);
  return (
    <Animated.View style={{ height: listHeight(wishes.length, g), width: "100%", opacity: fade }}>
      {wishes.map((w, i) => (
        <Card key={w.id} w={w} index={i} g={g} scrollY={scrollY} listTop={listTop} focus={focus} width={width} fresh={!first.current?.has(w.id)} glide={!resorted} {...handlers} />
      ))}
    </Animated.View>
  );
}

