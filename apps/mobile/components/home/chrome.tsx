import { useEffect,useMemo,useRef,useState } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { Animated, Platform, Pressable, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { transcribeWish } from "../../lib/agent";
import { useAuth } from "../../lib/auth";
import { useDandy } from "../../lib/dandy";
import { usePress } from "../../lib/motion";
import { PAGES, PAGE_COUNT, type PageId } from "../../lib/pager";
import { layout, space, usePalette } from "../../lib/theme";
import { PageSizeProvider } from "../../lib/page-size";
import { Composer, KeyboardDock } from "../inputs";
import { Icon, Wordmark } from "../lux";
import { WebPill, useWebPillVisible } from "../membership/web-pill";
import { AllowanceMeter } from "../membership/allowance-meter";
import { useMembershipTask } from "../../lib/membership/ui";
import { ListeningStrip, MicButton, useVoiceWish } from "../voice/say-wish";
import { useHome } from "./bridge";
import { offsetNode, usePager } from "./pager";
import { SoundButton } from "../sound-button";
import { ProfileAvatar } from "./profile-avatar";

/** What each page is called, for the dots' screen-reader names and the page headings. */
export function usePageNames(): Record<PageId, string> {
  const dandy = useDandy();
  return useMemo(() => ({ list: "The list", chat: dandy.name, details: "Details", money: "Money", settings: "Settings" }), [dandy.name]);
}

/** One page's mark on the rail: a hairline, gold for the page in front. */
const SEG_W = 14;
const SEG_H = 2;
const SEG_GAP = 6;

/**
 * Where you are among the pages (owner, 2026-12-02: the dots "look ugly and cheap. Pick a sleeker design"): five
 * hairlines, the one in front drawn in the theme's gold, the rest faint ink. The gold moves with the swipe, so a page
 * half turned shows half on each. Each hairline still turns to its page, inside a 44 pt target.
 */
function PageRail() {
  const p = usePalette();
  const { pos, span, shows, go } = usePager();
  const names = usePageNames();
  const lit = useMemo(
    () =>
      PAGES.map((_, i) => {
        const off = offsetNode(pos, i);
        const inputRange = span === 2 ? [-1, 0, 1, 2] : [-1, 0, 1];
        const outputRange = span === 2 ? [0, 1, 1, 0] : [0, 1, 0];
        return off.interpolate({ inputRange, outputRange, extrapolate: "clamp" });
      }),
    [pos, span],
  );
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center" }}>
      {PAGES.map((id, i) => (
        <Pressable key={id} accessibilityRole="tab" accessibilityLabel={names[id]} accessibilityState={{ selected: shows(id) }} onPress={() => go(id)} hitSlop={{ top: 12, bottom: 12 }} style={{ width: SEG_W + SEG_GAP, height: 44, alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: SEG_W, height: SEG_H, borderRadius: SEG_H / 2, backgroundColor: p.ink, opacity: 0.2 }} />
          <Animated.View style={{ position: "absolute", width: SEG_W, height: SEG_H, borderRadius: SEG_H / 2, backgroundColor: p.accentText, opacity: lit[i] }} />
        </Pressable>
      ))}
    </View>
  );
}

/** Narrower than this, the bar keeps the wordmark, the rail and the photo; the theme and sound stay rows in settings. */
const CONTROLS_FROM = 360;
/**
 * Room under the wordmark so it reads as the logo (owner, 2026-12-02: "not enough space underneath Dandelist"): the
 * controls sit in a 44 pt row and the bar reserves this much more below it before a page's content begins.
 */
const LOGO_ROOM = 12;
/** From here the membership pill fits in the bar; narrower, it sits under the bar on the right. */
const WIDE = 430;

function useMembershipRowHeight() {
  const { width, fontScale } = useWindowDimensions();
  const visible = useWebPillVisible();
  return width < WIDE && visible ? Math.max(44, Math.ceil(28 * (fontScale || 1))) : 0;
}
/** The space between the palette's touch area and the photo's, so one thumb never lands on both. */
const PALETTE_GAP = 12;
/** How far above the bar's foot its controls end: the 34 pt photo, the tallest, is centred in the 44 pt bar. */
const CONTROLS_CLEAR = 5;

/**
 * Colours one tap away (owner, 2026-10-29: "Put a color palette near the profile picture ... far enough away that
 * someone does not accidentally hit both ... no border or bubble"). A bare glyph in the theme's accent inside its
 * own 44 pt target; a press dims it, and a second tap while the chooser opens does nothing.
 */
export function PaletteButton() {
  const p = usePalette();
  const opening = useRef(false);
  const open = () => {
    if (opening.current) return;
    opening.current = true;
    router.push("/theme");
    setTimeout(() => (opening.current = false), 800);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Change theme"
      onPress={open}
      style={({ pressed }) => ({ width: layout.control.icon, height: layout.control.icon, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.55 : 1 })}
    >
      <Icon name="palette" size={22} color={p.accentText} />
    </Pressable>
  );
}

/**
 * The bar over every page: the wordmark (back to the list), the dots, sound on and off, the palette (to the themes)
 * and the profile picture (to settings). It stays put while the pages slide under it. In a spread it runs across both
 * pages, the wordmark and dots over the left one and the buttons over the right, so nothing sits on the fold.
 */
export function TopBar() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { go, span, width: pageWidth } = usePager();
  const spread = span === 2;
  const press = usePress(0.94);
  const gutter = layout.gutter(spread ? pageWidth : width);
  const mark = (
    <Pressable accessibilityRole="button" accessibilityLabel="The list" onPress={() => go("list")} hitSlop={8}>
      <Wordmark />
    </Pressable>
  );
  const p = usePalette();
  const edge = insets.top + layout.headerBar;
  // Where a page's content begins: under the controls' row and the logo's room.
  const membershipRow = useMembershipRowHeight();
  const room = edge + membershipRow + LOGO_ROOM;
  return (
    // On the web the bar is the page's banner landmark: the wordmark, the page rail and the controls a screen reader
    // can jump past to the page itself. Web only: on iOS a role would replace the traits the controls already give.
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, paddingTop: insets.top, paddingHorizontal: gutter }} {...(Platform.OS === "web" ? { role: "banner" as const } : null)}>
      {/* A scroll edge, not a bar: the page colour fades out under the wordmark, so content passing beneath stays legible. */}
      <LinearGradient pointerEvents="none" colors={[`rgba(${p.bgRgb}, 0.94)`, `rgba(${p.bgRgb}, 0.7)`, `rgba(${p.bgRgb}, 0)`]} locations={[0, 0.6, 1]} style={{ position: "absolute", top: 0, left: 0, right: 0, height: room + 28 }} />
      {/* And under the bar's own controls and the logo's room a stronger wash that ends where content begins (owner's
          screenshot, 2026-11-01: a quote scrolled under the bar showed at about half brightness behind the wordmark). */}
      <LinearGradient pointerEvents="none" colors={[`rgba(${p.bgRgb}, 0.85)`, `rgba(${p.bgRgb}, 0.85)`, `rgba(${p.bgRgb}, 0)`]} locations={[0, (edge - CONTROLS_CLEAR) / room, 1]} style={{ position: "absolute", top: 0, left: 0, right: 0, height: room }} />
      {/* The wordmark on the left, the rail between, the controls on the right (owner, 2026-12-02: "the placement of the
          buttons ... make them more ergonomic and smart"). Help left the bar: "Report a problem" is in settings and on
          every failed reply. Sound shows here only while it is on, as the one-tap mute it was asked for (2026-10-30);
          off, its switch is in settings. The palette stays beside the photo (2026-10-29). */}
      <View pointerEvents="box-none" style={{ height: layout.headerBar, flexDirection: "row", alignItems: "center", width: "100%", maxWidth: spread ? undefined : layout.list, alignSelf: "center" }}>
        {spread ? (
          <>
            <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", gap: space[24] }}>
              {mark}
              <PageRail />
            </View>
            <View pointerEvents="none" style={{ flex: 1 }} />
          </>
        ) : (
          <>
            {mark}
            <View pointerEvents="box-none" style={{ flex: 1, alignItems: "center", marginHorizontal: space[12] }}>
              <PageRail />
            </View>
          </>
        )}
        <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", gap: PALETTE_GAP }}>
          {width >= WIDE ? <WebPill /> : null}
          {width >= CONTROLS_FROM ? (
            <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center" }}>
              <SoundButton onlyWhileOn />
              <PaletteButton />
            </View>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={() => go("settings")} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={{ width: layout.control.chip, height: layout.control.chip, alignItems: "flex-end", justifyContent: "center" }}>
            <Animated.View style={{ transform: [{ scale: press.scale }] }}>
              <ProfileAvatar size={34} />
            </Animated.View>
          </Pressable>
        </View>
      </View>
      {membershipRow ? (
        <View testID="membership-header-row" pointerEvents="box-none" style={{ height: membershipRow, alignItems: "flex-end", justifyContent: "center" }}>
          <WebPill />
        </View>
      ) : null}
    </View>
  );
}

/** How far the top of a page's content sits below the window's top: under the bar. */
export function useTopRoom(): number {
  const insets = useSafeAreaInsets();
  return insets.top + layout.headerBar + useMembershipRowHeight() + LOGO_ROOM;
}

/**
 * The composer under the list and the chat. It stays where it is while those two slide past, and sinks away on the
 * other pages. Typing on the list and sending turns to the chat with the words already sent. In a spread it belongs to
 * the chat's page: it sits under the chat, moves with it, and fades as the chat leaves the spread.
 */
export function Dock() {
  const auth = useAuth();
  const dandy = useDandy();
  const home = useHome();
  const [membershipTyping,setMembershipTyping]=useState(false);
  useMembershipTask("typing",membershipTyping);
  const { pos, page, span, width: pageWidth } = usePager();
  const spread = span === 2;
  const { height } = useWindowDimensions();
  const voice = useVoiceWish({
    transcribe: (wav) => transcribeWish(auth.api, wav),
    onHeard: home.setDraft,
    onError: () => {},
  });
  // 0 on the list and the chat, 1 a page or more away (see lib/pager dockDistance).
  const ring = useMemo(() => Animated.modulo(pos, PAGE_COUNT), [pos]);
  const opacity = useMemo(() => ring.interpolate({ inputRange: [0, 1, 2, PAGE_COUNT - 1, PAGE_COUNT], outputRange: [1, 1, 0, 0, 1], extrapolate: "clamp" }), [ring]);
  const sink = useMemo(() => ring.interpolate({ inputRange: [0, 1, 2, PAGE_COUNT - 1, PAGE_COUNT], outputRange: [0, 0, 56, 56, 0], extrapolate: "clamp" }), [ring]);
  const chat = useMemo(() => offsetNode(pos, PAGES.indexOf("chat")), [pos]);
  const follow = useMemo(() => ({ x: Animated.multiply(chat, pageWidth), opacity: chat.interpolate({ inputRange: [-1, 0, 1, 2], outputRange: [0, 1, 1, 0], extrapolate: "clamp" }) }), [chat, pageWidth]);
  // In a spread this is exactly when the chat is in view: beside the list, or in front of Details.
  const here = page === "list" || page === "chat";
  useEffect(()=>{if(!here)setMembershipTyping(false);},[here]);
  return (
    <Animated.View
      pointerEvents={here ? "box-none" : "none"}
      style={spread ? { position: "absolute", left: 0, width: pageWidth, bottom: 0, top: 0, opacity: follow.opacity, transform: [{ translateX: follow.x }] } : { position: "absolute", left: 0, right: 0, bottom: 0, top: 0, opacity, transform: [{ translateY: sink }] }}
      aria-hidden={!here}
      // Away from the list and the chat the composer is out of sight, so on the web it leaves the Tab order too. There
      // it is also a named region, so a screen reader can jump straight to it (axe: all content in landmarks).
      {...(Platform.OS === "web" ? { inert: !here, role: "region" as const, "aria-label": `Message ${dandy.name}` } : null)}
    >
      <PageSizeProvider width={pageWidth} height={height}>
      <KeyboardDock onHeight={home.setDock} maxWidth={layout.column}>
        <AllowanceMeter/>
        <Composer
          ref={home.composer}
          value={home.draft}
          onChangeText={home.setDraft}
          onSend={(text)=>{setMembershipTyping(false);home.ask(text);}}
          placeholder={`Tell ${dandy.name} what you want...`}
          label={`Message ${dandy.name}`}
          busy={home.busy}
          // Whether the list's ideas show follows the layout too (components/home/bridge.tsx).
          onFocusChange={(focused)=>{setMembershipTyping(focused);home.setFocused(focused);}}
          idleAction={voice.supported ? <MicButton voice={voice} compact /> : undefined}
          cover={voice.phase !== "idle" ? <ListeningStrip voice={voice} /> : undefined}
        />
      </KeyboardDock>
      </PageSizeProvider>
    </Animated.View>
  );
}

