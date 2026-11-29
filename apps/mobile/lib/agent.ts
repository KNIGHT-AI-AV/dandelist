import type { Period } from "@dandelist/cost";
import { currentPersona } from "./persona-state";
import type { WishKind } from "./wishes";

/** Shapes the API's wish agent returns. The app shows these numbers; it never asks the model for one. */

export interface Draft {
  title: string;
  kind: WishKind;
  summary: string;
  specifics: { name: string; value: string }[];
  region: string;
  currency: string;
  unknowns: string[];
  /** The details that move the price, each with the answer the hunt used. */
  questions?: WishQuestion[];
  /** "priced" for almost every wish; money itself and the priceless have no shop price (lib/worth.ts). */
  worth?: "priced" | "money" | "priceless";
  /** Money: the amount the wish named, in `currency`. */
  amount?: number;
  /** Priceless: the Dandy's line for it. */
  line?: string;
  /** The bare name shops use, without a colour or touch the maker doesn't offer ("Mercedes-Benz G-Class"). */
  name?: string;
  /** False when the reading had to work out what was meant; `others` then holds up to three other likely names. */
  sure?: boolean;
  others?: string[];
  /**
   * When the wish named only a brand, a family or a kind of thing: up to five specific things it may mean, the one being
   * hunted first, each with a photo once the hunt has one (lib/guess.ts guessCandidates).
   */
  candidates?: WishCandidate[];
}

/** One specific thing a vague wish may mean: "Porsche 911 Carrera S" is make Porsche, model 911, variant Carrera S. */
export interface WishCandidate {
  name: string;
  make: string;
  model: string;
  variant: string;
  image?: MediaImage;
}

/**
 * The card for a wish no shop prices, in place of options: money, with the amount the wish named in US cents when it
 * named one, or priceless, with the Dandy's line.
 */
export type WorthCard =
  | { worth: "money"; title: string; kind: WishKind; amountCents?: number }
  | { worth: "priceless"; title: string; kind: WishKind; line: string };

/**
 * A detail that moves the price, with the answer the hunt used: the agent's likely pick, or the person's own
 * (`answered`). Questions never hold a hunt up; the card lets the person change one, or type their own, and hunt again.
 */
export interface WishQuestion {
  id: string;
  label: string;
  options: string[];
  picked: string;
  answered?: boolean;
}

export interface Question {
  question: string;
  choices: string[];
}

export interface Answer {
  question: string;
  answer: string;
}

/**
 * What the shopping and media tools did. These arrive as "note" steps carrying an `event`, so a ledger that only
 * knows notes still shows their text; switch on `event.kind` to draw a richer line.
 */
export type AgentEvent =
  /** Searched shops: one Google Shopping search and how many offers came back. */
  | { kind: "shop"; query: string; offers: number }
  /** Looked for 3D models on Sketchfab. */
  | { kind: "search3d"; query: string; found: number }
  /** Found photos for an option: how many, and the best one's size and source. */
  | { kind: "photos"; label: string; count: number; best?: { width: number; height: number; source: string } }
  /** Found a 3D model that truly matches. */
  | { kind: "model3d"; name: string; author: string }
  /** Image work with Meta's models: a SAM 3.1 cutout, a Muse Image upscale or a generated fallback picture. */
  | { kind: "imagework"; how: "cutout" | "upscaled" | "generated"; label: string; ok: boolean }
  /** The agent's own one-line reason for what it does next. */
  | { kind: "thought"; text: string };

export type Step = (
  | { type: "search"; query: string; at: string }
  | { type: "open"; url: string; title?: string; ok: boolean; imageUrl?: string; at: string }
  | { type: "fx"; from: string; to: string; rate?: number; at: string }
  /** `listed`: not confirmed on the seller's page, but a named merchant lists it at this price in today's shopping search. */
  | { type: "check"; url: string; verified: boolean; listed?: boolean; at: string }
  | { type: "price"; label: string; upfrontCents?: number; at: string }
  | { type: "explain"; at: string }
  | { type: "note"; text: string; event?: AgentEvent; at: string }
) & {
  /** One short line the server wrote for the app's single working row. */
  line?: string;
};

export type MediaKind = "product" | "vehicle" | "place" | "experience" | "other";

export interface MediaImage {
  url: string;
  width?: number;
  height?: number;
  /** Where it came from: a site like leica-camera.com, "Google Shopping", "commons.wikimedia.org" or "Meta Muse Image". */
  source: string;
  credit?: string;
  license?: string;
  /** A Commons File page for this exact photograph; other providers keep their existing fields. */
  sourcePage?: string;
  /** Transparent or cut-out background. */
  clean?: boolean;
  /** Made or reworked by Muse Image: label it as generated. */
  generated?: boolean;
  /** A stand-in of the wish's broad form (another colour, say), found when the very thing was not: say so. */
  similar?: boolean;
}

export interface Model3d {
  provider: "sketchfab";
  uid: string;
  name: string;
  author: string;
  license: string;
  /** Sketchfab player: autostart, dark theme, transparent background, no hint (the app draws its own). */
  embedUrl: string;
  thumbnail: string;
}

/** The product lifted out of a real photo by SAM 3.1, as a transparent PNG. */
export interface Cutout {
  url: string;
  width: number;
  height: number;
  /** The real photo it was cut from. */
  from: string;
  model: "sam-3.1";
}

/** Real photos first, best first. Save it with the wish as details.agent.media. */
export interface Media {
  kind: MediaKind;
  images: MediaImage[];
  model3d?: Model3d;
  cutout?: Cutout;
}

/** One part of a trip's price, such as the flights or the nights at a hotel, priced on its own page. */
export interface PricePart {
  label: string;
  kind: "flight" | "lodging" | "other";
  seller: string;
  url: string;
  /** One night, one traveller's fare, or the whole party's fare. */
  unitCents: number;
  quantity: number;
  unit: "night" | "person" | "trip";
  /** unitCents × quantity. */
  totalCents: number;
  source: { currency: string; price: number; rate: number; rateDate: string };
  status: "verified" | "estimate";
  statusLabel: string;
  evidence: string;
}

export interface PriceOption {
  label: string;
  seller: string;
  url: string;
  /** For a trip, the sum of its parts. */
  upfrontCents: number;
  recurring: { label: string; amountCents: number; period: Period }[];
  source: { currency: string; price: number; rate: number; rateDate: string };
  /**
   * verified only when the price was read on a page whose host belongs to the seller (for a trip, every part was);
   * everything else is an estimate.
   */
  status: "verified" | "estimate";
  /**
   * Honest, ready-to-show words for where the price came from: "Checked on leica-camera.com", "Checked on Adorama
   * via shopping search" (a named merchant's listing today; its page unchecked), "Estimate: seen on someblog.com,
   * not Herman Miller's own site", "2 of 2 parts checked on the sellers' sites", or "Estimate".
   */
  statusLabel: string;
  /** Present when the price is a merchant's listing in today's shopping search. */
  listing?: { merchant: string; title: string; condition?: "new" | "used" | "refurbished" };
  /** Trips only: flights, nights × nightly rate and so on, each with its own source. */
  parts?: PricePart[];
  evidence: string;
  confidence: "high" | "medium" | "low";
  imageUrl?: string;
  media?: Media;
  checkedAt: string;
  totals: { monthlyCents: number; horizonCents: number; spreadMonthlyCents: number };
}

export interface Run {
  id: string;
  status: "running" | "done" | "error";
  /** The wish as read, a few seconds in; its questions come with it or soon after. */
  draft?: Draft | null;
  steps: Step[];
  /**
   * While the run is still going, the fast card alone (`provisional`), usually 10 to 15 s in; at "done" the best
   * option first, with each question and the answer this hunt used.
   */
  result: {
    options: PriceOption[];
    explanation: string;
    note: string;
    horizonYears: number;
    questions?: WishQuestion[];
    provisional?: boolean;
    /** Money or priceless: no options, this card instead. */
    worth?: WorthCard;
    /** A money wish's checked photo, when one was found. */
    photo?: { imageUrl: string; media: Media };
  } | null;
  error: string | null;
  cached?: boolean;
  createdAt: string;
}

type Api = (path: string, init?: RequestInit) => Promise<Response>;
export class MembershipRequestError extends Error {
  constructor(message:string,readonly status:number,readonly code?:string,readonly resetAt?:string){super(message);}
}

async function read<T>(res: Response | null, fallback: string): Promise<T> {
  if (!res) throw new Error("Can't reach Dandelist. Check your connection.");
  const body = (await res.json().catch(() => null)) as (T & { error?: string;code?:string;resetAt?:string }) | null;
  if (!res.ok || !body) throw new MembershipRequestError(body?.error ?? fallback,res.status,body?.code,body?.resetAt);
  return body;
}

const json = (body: unknown,key?:string): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json",...(key?{"Idempotency-Key":key}:{}) }, body: JSON.stringify(body) });

export async function interpretWish(api: Api, text: string) {
  return read<{ draft: Draft; questions: Question[] }>(await api("/agent/interpret", json({ text })).catch(() => null), "Couldn't read that wish. Try again.");
}

/** Say your wish: the recorded clip (a 16 kHz mono WAV) in, the words Muse Voice Transcribe heard out. */
export async function transcribeWish(api: Api, wav: Uint8Array) {
  const init: RequestInit = { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav as unknown as BodyInit };
  return (await read<{ text: string }>(await api("/agent/transcribe", init).catch(() => null), "Couldn't hear that. Try again, or type it.")).text;
}

export async function startResearch(api: Api, draft: Draft, answers: Answer[],key?:string) {
  return (await read<{ run: Run }>(await api("/agent/runs", json({ draft, answers, persona: currentPersona() },key)).catch(() => null), "Couldn't start the research.")).run;
}

/**
 * Hunts one wish straight from the person's words, with no separate read first; or again from a run's draft with
 * changed answers, given by question id. `price` is a money or priceless card's "Price it": hunt the words as an
 * ordinary priced wish. Poll it with getRun.
 */
export async function startHunt(api: Api, wish: { text: string; price?: boolean } | { draft: Draft; answers: Answer[] },key?:string) {
  return (await read<{ run: Run }>(await api("/agent/runs", json({ ...wish, persona: currentPersona() },key)).catch(() => null), "Couldn't start the research.")).run;
}

/** A photo the AI found for a wish: its address and the media to save with it. */
export interface FoundPhoto {
  imageUrl: string;
  media: Media;
}

/**
 * A retake (owner, 2026-10-29): the AI looks for a better photo of this wish with its context (what it is, what kind,
 * where), never one already shown.
 */
/** A better photo, never one in `exclude`; the first of those is the one being turned down. `page` is where the wish was priced. */
export async function retakePhoto(api: Api, wish: { title: string; kind: Draft["kind"]; summary?: string; page?: string }, exclude: string[],key?:string) {
  return (await read<{ photo: FoundPhoto }>(await api("/agent/photo", json({ ...wish, exclude: exclude.filter(Boolean).slice(0, 20) },key)).catch(() => null), "Couldn't find a new photo.")).photo;
}

export async function getRun(api: Api, id: string) {
  return (await read<{ run: Run }>(await api(`/agent/runs/${id}`).catch(() => null), "Lost track of the research.")).run;
}

/**
 * A run by id, or null when the server says it's gone for good (404). Anything else that goes wrong (a dropped
 * connection, a busy server, a sign-in to refresh) throws, so the caller can keep following it instead of starting over.
 */
export async function runIfKnown(api: Api, id: string): Promise<Run | null> {
  const res = await api(`/agent/runs/${id}`).catch(() => null);
  if (res?.status === 404) return null;
  return (await read<{ run: Run }>(res, "Lost track of the research.")).run;
}

/**
 * What a card that comes back does with the hunt it remembers (components/chat/hunt-card.tsx): show it, keep following it
 * when the server can't answer just now, or hunt afresh only when the server says it's gone (review of #134: a dropped
 * connection must not pay for a second hunt at another price).
 */
export async function resumeHunt(api: Api, id: string): Promise<{ kind: "run"; run: Run } | { kind: "follow" } | { kind: "fresh" }> {
  try {
    const run = await runIfKnown(api, id);
    return run ? { kind: "run", run } : { kind: "fresh" };
  } catch {
    return { kind: "follow" };
  }
}
