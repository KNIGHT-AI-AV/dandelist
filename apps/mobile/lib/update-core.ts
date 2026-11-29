/**
 * The update prompt's rules, with no React Native in them so tests can check them (owner, 2026-10-30: "a nice little
 * pop-up when they first log in or get onto the app ... And if they deny it, then the next time they go to the app,
 * it'll prompt them again"). `updater` comes from update.native.ts on phones and update.ts on the web, and
 * components/update-prompt.tsx shows the prompt.
 *
 * One file says what is newest: latest.json, served with the web app from apps/mobile/public, so publishing it is a
 * web deploy and never an API release:
 *
 *   { "ios": { "build": 21, "url": "<TestFlight's public link>",
 *              "store": { "build": 20, "version": "1.4.0", "url": "https://apps.apple.com/app/id..." } },
 *     "android": { "build": 14, "url": "<the APK>",
 *                  "store": { "build": 12, "url": "https://play.google.com/store/apps/details?id=..." } },
 *     "web": { "version": "<written by scripts/deploy-web.mjs>" } }
 *
 * Each phone platform has two routes, and a build reads only its own (its channel, set at build time by
 * EXPO_PUBLIC_UPDATE_CHANNEL; see update.native.ts). A preview build (TestFlight, the sideloaded APK) reads the
 * preview route: today's flat build and url, or a nested "preview" object. A store build (App Store, Google Play)
 * reads only "store", whose url must be its platform's official listing (apps.apple.com, play.google.com), so a
 * retail install is never sent to TestFlight or a sideload because a preview build is higher. A missing channel
 * counts as store. Builds already installed read the flat fields, so keep the preview there and add "store" beside it.
 *
 * Raise a route's build (and its url) only once that build can be installed from the url: a TestFlight build after
 * Apple's beta review, an APK once it is uploaded, a store build once that store serves it to everyone. A store entry
 * marked "staged" or "prerelease", or naming a version that isn't digits and dots, is not offered. scripts/deploy-web.mjs
 * writes web.version, the commit the deployed bundle was built from, which the bundle carries as EXPO_PUBLIC_WEB_VERSION.
 *
 * An entry may also carry two optional fields. "version" is the name people see ("1.4.0"), and the prompt names it.
 * "minBuild", honoured only in a "store" route, is the lowest build that may keep running without updating: a store
 * build below it gets "Update required", with no Later. Leave minBuild out unless the owner has authorized it.
 *
 * A phone whose own build is lower than its platform's entry is offered the url; a web page whose bundle version
 * differs from web.version is offered a reload. The check runs once a visit: at launch, and when the app comes back
 * after AWAY_MS or more in the background. iOS often resumes a suspended app rather than launching it again, and that
 * is still "the next time they go to the app". "Later" closes the prompt for the rest of the visit. Settings' "Check
 * for updates" runs the same check at once (checkNow) and shows its offer even after a Later.
 */

export type Os = "ios" | "android";

/** Where a phone's build was installed from: the official store, or a preview (TestFlight, the sideloaded APK). */
export type Channel = "store" | "preview";

/** A build's channel from its build-time value: only "preview" is a preview. Anything else, or nothing, is the store. */
export function channelOf(v: unknown): Channel {
  return v === "preview" ? "preview" : "store";
}

/** What runs here: a phone's build number and channel, or the commit the web bundle was built from. */
export type Running = { platform: Os; build: number; channel: Channel } | { platform: "web"; version: string };

export interface StoreEntry {
  build: number;
  url: string;
  /** The version people see ("1.4.0"), when latest.json gives a valid one. */
  version?: string;
  /** The lowest build that may keep running without updating: only ever in a store route, when valid. */
  minBuild?: number;
}

/** One phone platform's routes: the official store listing, and the preview (TestFlight or the APK). */
export interface Routes {
  store: StoreEntry | null;
  preview: StoreEntry | null;
}

export interface Latest {
  ios: Routes;
  android: Routes;
  web: { version: string } | null;
}

/**
 * An update to offer. `target` names what it leads to, so the web never offers a reload that already failed to help.
 * A store offer may name the version it leads to, and is `required` when this build is below the entry's minBuild. A
 * reload never names a version (the web's is a commit) and is never required.
 */
export type Offer = { kind: "store"; url: string; target: string; version?: string; required?: true } | { kind: "reload"; target: string };
export type StoreOffer = Extract<Offer, { kind: "store" }>;

/** What each platform runs, where it reads latest.json and how it takes someone to the update. */
export interface Updater {
  /** What runs here, or null where nothing is offered (development builds, Expo Go, a web build without a version). */
  running: Running | null;
  /** latest.json's address. */
  source: string;
  /** The reload this browser tab already tried (web only), so a reload that changed nothing doesn't ask again. */
  tried(): string | null;
  /** Goes to the update: the store link on a phone, a reload on the web. */
  go(offer: Offer): void;
}

/** A build number from a number or a string of digits ("21"); null for anything else, zero included. */
export function buildNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The button only ever opens a web address, whatever the file says. */
const HTTPS = /^https:\/\/[^\s"'<>\\]+$/i;

/** A version people can read: digits joined by single dots ("1.4.0"), at most 20 characters. */
const VERSION = /^\d+(?:\.\d+)*$/;
export const VERSION_MAX = 20;

/** The version to name, or null for anything else (letters, spaces, markup, an empty or overlong string). */
export function versionName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length <= VERSION_MAX && VERSION.test(s) ? s : null;
}

/** The only links a store build may be offered: its platform's official listing, over https, with no port or login. */
export const LISTING: Readonly<Record<Os, RegExp>> = {
  ios: /^https:\/\/apps\.apple\.com(?:\/[^\s"'<>\\]*)?$/i,
  android: /^https:\/\/play\.google\.com(?:\/[^\s"'<>\\]*)?$/i,
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A staged or prerelease marker: present with any value but false. */
const marked = (v: unknown) => v !== undefined && v !== false;

function routeEntry(v: unknown, route: Channel, os: Os): StoreEntry | null {
  if (!isObject(v)) return null;
  const { build, url, version, minBuild, staged, prerelease } = v;
  const b = buildNumber(build);
  if (b === null || typeof url !== "string" || !HTTPS.test(url.trim())) return null;
  const entry: StoreEntry = { build: b, url: url.trim() };
  const name = versionName(version);
  if (route === "store") {
    // Only a build that store already serves, at its official listing. A version like "1.5.0-beta" is a prerelease.
    if (!LISTING[os].test(entry.url) || marked(staged) || marked(prerelease) || (version !== undefined && !name)) return null;
    // A minimum above the entry's own build could never be met from its url, so it counts as no minimum.
    const min = buildNumber(minBuild);
    if (min !== null && min <= b) entry.minBuild = min;
  }
  if (name) entry.version = name;
  return entry;
}

/** A platform's routes. Today's flat entry is the preview, so builds already installed keep reading what they read. */
function routes(v: unknown, os: Os): Routes {
  if (!isObject(v)) return { store: null, preview: null };
  return { store: routeEntry(v.store, "store", os), preview: routeEntry("preview" in v ? v.preview : v, "preview", os) };
}

/**
 * latest.json as data. An entry without a whole build and an https link is left out, and so is a web entry without a
 * version, so an empty url means that platform is never asked. An invalid version or minBuild is dropped on its own,
 * leaving the entry as it would be without it, except in a store route, where an invalid version means a prerelease.
 */
export function parseLatest(raw: unknown): Latest | null {
  if (!isObject(raw)) return null;
  const web = isObject(raw.web) ? raw.web.version : undefined;
  return { ios: routes(raw.ios, "ios"), android: routes(raw.android, "android"), web: typeof web === "string" && web.trim() ? { version: web.trim() } : null };
}

/**
 * The update to offer, if any. A phone is offered only a strictly higher build from its own platform's route for its
 * own channel, never an equal or older one: a store build never sees the preview route. The update is required only
 * on a store build below the store route's minBuild. The web is offered any other version, because a reload can only
 * fetch what is deployed, unless this tab already reloaded for that version (`tried`) and still runs the old bundle.
 */
export function offerFor(running: Running, latest: Latest | null, tried: string | null = null): Offer | null {
  if (!latest) return null;
  if (running.platform === "web") {
    const v = latest.web?.version;
    const target = `web:${v}`;
    return v && v !== running.version && target !== tried ? { kind: "reload", target } : null;
  }
  const channel = channelOf(running.channel);
  const entry = latest[running.platform][channel];
  if (!entry || entry.build <= running.build) return null;
  const offer: StoreOffer = { kind: "store", url: entry.url, target: `${running.platform}:${entry.build}` };
  if (entry.version) offer.version = entry.version;
  if (channel === "store" && entry.minBuild !== undefined && running.build < entry.minBuild) offer.required = true;
  return offer;
}

/**
 * What the rest of the app is doing that the prompt must never interrupt: a membership sheet on screen or its inline
 * limit notice waiting on a choice (`display`, `inline`), a purchase or checkout under way (`busy`), all from the
 * membership context (lib/membership/ui.tsx), and a hunt, price check or other agent work running (lib/activity's
 * tasks). The prompt waits while any holds, required or not.
 */
export function promptWaits(membership: { display: unknown; inline: unknown; busy: boolean }, tasks: readonly unknown[]): boolean {
  return membership.display != null || membership.inline != null || membership.busy || tasks.length > 0;
}

/** How long the check may take before it counts as no answer. */
export const CHECK_TIMEOUT_MS = 5000;

/** The slice of fetch the check uses, so tests can stand in for it. */
export type Get = (url: string, init: { cache: "no-store"; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Reads latest.json past every cache. Null on any failure (offline, slow, missing, not JSON); never throws. */
export async function fetchLatest(url: string, get: Get = (u, init) => fetch(u, init), timeoutMs = CHECK_TIMEOUT_MS): Promise<Latest | null> {
  const abort = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort?.abort();
      resolve(null);
    }, timeoutMs);
  });
  const read = (async () => {
    const res = await get(url, { cache: "no-store", signal: abort?.signal });
    return res.ok ? parseLatest(await res.json()) : null;
  })().catch(() => null);
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** This long in the background and the app counts as opened anew: it checks again, and an earlier "Later" is gone. */
export const AWAY_MS = 30 * 60_000;

export interface Prompt {
  /** 1 at launch, and one more each time the app comes back after AWAY_MS or more in the background. */
  visit: number;
  /** When the app went to the background, or null while it is in front. */
  awaySince: number | null;
  /** This visit's answer from latest.json: the update to offer, or null (nothing newer, no answer yet, a failed check). */
  offer: Offer | null;
  /** The visit in which the person chose Later or Update; the prompt stays closed for the rest of it. */
  answeredIn: number | null;
}

export type PromptEvent =
  | { type: "background"; at: number }
  | { type: "active"; at: number }
  | { type: "checked"; visit: number; offer: Offer | null }
  | { type: "manual"; offer: Offer }
  | { type: "answered" };

/** Every launch starts here, with nothing answered: a "Later" from the last launch is gone. */
export const LAUNCH: Prompt = { visit: 1, awaySince: null, offer: null, answeredIn: null };

export function promptStep(s: Prompt, e: PromptEvent): Prompt {
  switch (e.type) {
    case "background":
      return s.awaySince === null ? { ...s, awaySince: e.at } : s;
    case "active":
      if (s.awaySince === null) return s;
      // A short trip away is the same visit. A long one is a new visit, which waits for its own check.
      return e.at - s.awaySince >= AWAY_MS ? { ...s, visit: s.visit + 1, awaySince: null, offer: null } : { ...s, awaySince: null };
    case "checked":
      // An answer that arrives after its visit ended is stale. A failed check never takes back what Settings' check
      // found moments earlier in the same visit.
      return e.visit === s.visit ? { ...s, offer: e.offer ?? s.offer } : s;
    case "manual":
      // The person asked from Settings: the offer shows again even after a Later this visit.
      return { ...s, offer: e.offer, answeredIn: null };
    case "answered":
      return { ...s, answeredIn: s.visit };
  }
}

/** Whether an offer must be taken before the app goes on: no Later, and no answer closes it. */
export function isRequired(offer: Offer | null): boolean {
  return offer?.kind === "store" && offer.required === true;
}

/**
 * Whether there is an update to offer and the person hasn't answered it this visit. A required update is always due,
 * so it shows again whenever the person comes back to the calm home. The screen decides the moment.
 */
export function promptDue(s: Prompt): boolean {
  return s.offer !== null && (isRequired(s.offer) || s.answeredIn !== s.visit);
}

/** What Settings' "Check for updates" found: an update (now with the prompt), nothing newer, or no answer. */
export type CheckResult = "offer" | "none" | "failed";

const manualListeners = new Set<(offer: Offer) => void>();

/** The prompt hears here what Settings' check finds. Returns the way to stop listening. */
export function onManualOffer(listener: (offer: Offer) => void): () => void {
  manualListeners.add(listener);
  return () => void manualListeners.delete(listener);
}

/**
 * Settings' "Check for updates": the visit's check, run at once. An offer goes to the prompt (onManualOffer), which
 * shows it on the calm home even after a Later. The web's `tried` is left out because the person asked: a newer
 * deployed version is offered as a reload rather than called the latest. "failed" when there was no answer (offline,
 * slow, not JSON) or nothing here to compare (a development build), so it never claims to be the latest by mistake.
 */
export async function checkNow(u: Pick<Updater, "running" | "source">, get?: Get, timeoutMs?: number): Promise<CheckResult> {
  if (!u.running) return "failed";
  const latest = await fetchLatest(u.source, get, timeoutMs);
  if (!latest) return "failed";
  const offer = offerFor(u.running, latest);
  if (!offer) return "none";
  manualListeners.forEach((l) => l(offer));
  return "offer";
}
