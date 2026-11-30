import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../lib/agent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mock = vi.hoisted(() => ({ api: vi.fn(), signIn: 1, params: {} as Record<string, string> }));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ width: 390 }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("expo-router", () => ({ router: {}, useLocalSearchParams: () => mock.params }));
vi.mock("../lib/auth", () => ({
  useAuth: () => ({ api: mock.api, user: { id: String(mock.signIn) } }),
  currentSignIn: () => mock.signIn,
  bindToSignIn: (api: typeof mock.api, owner: number) => (path: string, init?: RequestInit) => {
    if (mock.signIn !== owner) throw new Error("The sign-in changed.");
    return api(path, init);
  },
}));
vi.mock("../lib/theme", async () => ({
  ...(await import("../lib/palette")),
  usePalette: () => ({ bg: "#fff", ink: "#000" }),
  useType: () => ({ display: {}, title1: {} }),
}));
vi.mock("../lib/wishes", () => ({
  useWishes: () => ({ wishes: [{ details: { agent: { imageUrl: "https://example.invalid/fixture.jpg" } } }] }),
}));
vi.mock("../lib/currency", () => ({ useMoney: () => ({ rate: 1, unit: 100, symbol: "$" }) }));
vi.mock("../lib/activity", () => ({ startTask: vi.fn(), endTask: vi.fn() }));
vi.mock("../lib/picks", () => ({ answerPick: vi.fn(), pickAdded: vi.fn() }));
vi.mock("../lib/motion", () => ({ haptic: { select: vi.fn() } }));
vi.mock("../lib/reveal", () => ({ clarityOf: () => 0, deckFor: () => [], thoughtOf: () => null }));
vi.mock("../lib/waiting", () => ({ useWaitingMusic: vi.fn() }));
vi.mock("../lib/membership/ui", () => ({
  useMembershipUI: () => ({ value: null, begin: () => () => {}, key: () => "synthetic-hunt", refresh: vi.fn() }),
  useMembershipTask: vi.fn(),
}));
vi.mock("./lux", () => ({
  AgentDot: "AgentDot", Backdrop: "Backdrop", Chip: "Chip", EdgeFade: "EdgeFade", ErrorLine: "ErrorLine",
  Eyebrow: "Eyebrow", Glass: "Glass", Grain: "Grain", IconButton: "IconButton", Money: "Money",
  Photo: "Photo", PrimaryButton: "PrimaryButton", Protect: "Protect", QuietButton: "QuietButton", Shade: "Shade",
}));
vi.mock("./sound-button", () => ({ SoundButton: "SoundButton" }));
vi.mock("./statement", () => ({ Statement: "Statement", Take: "Take" }));
vi.mock("./ledger", () => ({ Ledger: "Ledger" }));
vi.mock("./refine", () => ({ RefinePanel: "RefinePanel" }));
vi.mock("./add-another", () => ({ AddAnotherDock: "AddAnotherDock" }));
vi.mock("./ask", () => ({ AskNote: "AskNote" }));
vi.mock("./atmosphere", () => ({ Atmosphere: "Atmosphere" }));
vi.mock("./wish-reveal", () => ({ Carve: "Carve", RevealPhoto: "RevealPhoto", ThoughtLine: "ThoughtLine" }));
vi.mock("./wish-field", () => ({ FIELD_MIN: 64, WISH_MAX: 300, WishField: "WishField" }));
vi.mock("./voice/say-wish", () => ({
  ListeningPanel: "ListeningPanel", MicButton: "MicButton", useVoiceWish: () => ({ phase: "idle" }),
}));
vi.mock("./inputs", () => ({ KeyboardDock: "KeyboardDock", KeyboardScroll: "KeyboardScroll", dockRoom: () => 0 }));
vi.mock("./welcome/kit", () => ({ Rise: "Rise" }));
vi.mock("./worth", () => ({ AmountPicker: "AmountPicker", PricelessPrice: "PricelessPrice", glyphFor: () => "" }));
vi.mock("./membership/allowance-meter", () => ({ AllowanceMeter: "AllowanceMeter" }));
vi.mock("./membership/limit-sheet", () => ({ LimitNotice: "LimitNotice" }));
vi.mock("./membership/inline-surfaces", () => ({ LastResearchNote: "LastResearchNote", AfterSuccessCard: "AfterSuccessCard" }));

const { default: NewWish } = await import("../app/wishes/new");

const title = "Synthetic wish";
const run: Run = {
  id: "run-1", status: "running", result: null, steps: [], error: null, createdAt: "2026-11-30T00:00:00Z",
};
const done: Run = {
  ...run,
  status: "done",
  result: {
    options: [{
      label: title, seller: "Synthetic seller", url: "https://example.invalid/fixture", upfrontCents: 1200,
      recurring: [], source: { currency: "USD", price: 12, rate: 1, rateDate: "2026-11-30" },
      status: "verified", statusLabel: "Checked on the page", evidence: "Synthetic price fixture", confidence: "high",
      checkedAt: run.createdAt, totals: { monthlyCents: 0, horizonCents: 1200, spreadMonthlyCents: 100 },
    }],
    explanation: "", note: "", horizonYears: 1,
  },
};

let root: ReactTestRenderer | undefined;
const response = (value: Run) => new Response(JSON.stringify({ run: value }));
const busy = () => new Response(JSON.stringify({ error: "Busy." }), { status: 503 });
const buttons = (label: string) => root!.root.findAll((node) =>
  (node.type === ("PrimaryButton" as never) || node.type === ("QuietButton" as never)) && node.props.label === label);
const press = (label: string) => act(async () => buttons(label)[0]!.props.onPress());
const elapse = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const requestPaths = () => mock.api.mock.calls.map(([path, init]) => `${init?.method ?? "GET"} ${path}`);

async function start() {
  await act(async () => { root = create(createElement(NewWish)); });
  await act(async () => root!.root.findByType("WishField" as never).props.onChangeText(title));
  await press("Hunt for it");
  expect(requestPaths()).toEqual(["POST /agent/runs"]);
  expect(mock.api.mock.calls[0]?.[1]).toMatchObject({
    body: JSON.stringify({ text: title }),
    headers: { "Idempotency-Key": "synthetic-hunt" },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mock.signIn = 1;
  mock.params = {};
  mock.api.mockReset();
  mock.api.mockImplementation(async (path: string) => { throw new Error(`Unexpected request: ${path}`); });
  mock.api.mockResolvedValueOnce(response(run));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("New wish research status recovery", () => {
  it("keeps following the same run after a network failure and renders its completed price", async () => {
    mock.api.mockRejectedValueOnce(new TypeError("Connection dropped"));
    mock.api.mockResolvedValueOnce(response(run));
    mock.api.mockResolvedValueOnce(response(done));
    await start();
    await elapse(1500);
    await elapse(3000);
    await elapse(1500);
    expect(requestPaths()).toEqual(["POST /agent/runs", ...Array(3).fill("GET /agent/runs/run-1")]);
    expect(buttons("Add to my list")).toHaveLength(1);
    expect(buttons("Check research status")).toHaveLength(0);
    await elapse(30_000);
    expect(mock.api).toHaveBeenCalledTimes(4);
  });

  it("stops after three failed reads and checks the same run from an explicit status action", async () => {
    mock.api.mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy());
    mock.api.mockResolvedValueOnce(response(done));
    await start();
    await elapse(30_000);
    expect(requestPaths()).toEqual(["POST /agent/runs", ...Array(3).fill("GET /agent/runs/run-1")]);
    expect(root!.root.findAllByType("AgentDot" as never)).toHaveLength(0);
    expect(root!.root.findByType("RevealPhoto" as never).props.done).toBe(true);
    expect(root!.root.findAllByType("AddAnotherDock" as never)).toHaveLength(1);
    expect(buttons("Try again")).toHaveLength(0);
    await elapse(30_000);
    expect(mock.api).toHaveBeenCalledTimes(4);
    const check = buttons("Check research status")[0]!.props.onPress;
    await act(async () => { check(); check(); });
    await elapse(1500);
    expect(requestPaths()).toEqual(["POST /agent/runs", ...Array(4).fill("GET /agent/runs/run-1")]);
    expect(buttons("Add to my list")).toHaveLength(1);
    expect(buttons("Check research status")).toHaveLength(0);
  });

  it("offers the same-run status check after stalled reads even if the transport ignores abort", async () => {
    const stalled = Promise.withResolvers<Response>();
    mock.api.mockReturnValueOnce(stalled.promise).mockReturnValueOnce(stalled.promise).mockReturnValueOnce(stalled.promise);
    mock.api.mockResolvedValueOnce(response(done));
    await start();
    await elapse(55_500); // Three 15-second deadlines, plus the initial wait and two backoffs.
    expect(requestPaths()).toEqual(["POST /agent/runs", ...Array(3).fill("GET /agent/runs/run-1")]);
    expect(mock.api.mock.calls.slice(1).map(([, init]) => init.signal.aborted)).toEqual([true, true, true]);
    expect(buttons("Check research status")).toHaveLength(1);
    await press("Check research status");
    await elapse(1500);
    await act(async () => stalled.resolve(response({ ...run, status: "error", error: "Stale result." })));
    expect(buttons("Add to my list")).toHaveLength(1);
    expect(buttons("Try again")).toHaveLength(0);
    expect(requestPaths()).toEqual(["POST /agent/runs", ...Array(4).fill("GET /agent/runs/run-1")]);
  });

  it("does not apply an in-flight completion after sign-out, even before the route rerenders", async () => {
    const read = Promise.withResolvers<Response>();
    mock.api.mockReturnValueOnce(read.promise);
    await start();
    await elapse(1500);
    mock.signIn++;
    await act(async () => read.resolve(response(done)));
    expect(buttons("Add to my list")).toHaveLength(0);
    await act(async () => root!.update(createElement(NewWish)));
    expect(root!.root.findByType("WishField" as never).props.value).toBe("");
    await elapse(30_000);
    expect(requestPaths()).toEqual(["POST /agent/runs", "GET /agent/runs/run-1"]);
  });

  it("clears the draft and busy state on sign-in change without restarting an old route handoff", async () => {
    const post = Promise.withResolvers<Response>();
    mock.params = { text: title, pick: "synthetic-pick" };
    mock.api.mockReset();
    mock.api.mockReturnValueOnce(post.promise);
    await act(async () => { root = create(createElement(NewWish)); });
    expect(buttons("Hunt for it")[0]!.props.busy).toBe(true);
    mock.signIn++;
    await act(async () => root!.update(createElement(NewWish)));
    expect(root!.root.findByType("WishField" as never).props.value).toBe("");
    expect(buttons("Hunt for it")[0]!.props.busy).toBe(false);
    await act(async () => post.resolve(response(done)));
    await elapse(30_000);
    expect(buttons("Add to my list")).toHaveLength(0);
    expect(requestPaths()).toEqual(["POST /agent/runs"]);
  });

  it.each(["unmount", "sign-out"])("aborts an in-flight status read on %s and does not retry", async (end) => {
    const read = Promise.withResolvers<Response>();
    mock.api.mockReturnValueOnce(read.promise);
    await start();
    await elapse(1500);
    const signal = mock.api.mock.calls[1]?.[1]?.signal as AbortSignal | undefined;
    expect(signal?.aborted).toBe(false);
    if (end === "unmount") {
      await act(async () => root!.unmount());
      root = undefined;
    } else {
      mock.signIn++;
      await act(async () => root!.update(createElement(NewWish)));
    }
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => read.reject(new TypeError("Connection dropped")));
    await elapse(30_000);
    expect(requestPaths()).toEqual(["POST /agent/runs", "GET /agent/runs/run-1"]);
  });

  it("preserves the existing terminal server failure action", async () => {
    mock.api.mockResolvedValueOnce(response({ ...run, status: "error", error: "Research stopped on the server." }));
    await start();
    await elapse(1500);
    expect(buttons("Try again")).toHaveLength(1);
    expect(buttons("Check research status")).toHaveLength(0);
    await elapse(30_000);
    expect(mock.api).toHaveBeenCalledTimes(2);
  });
});
