import { fetch as streamingFetch } from "expo/fetch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAIR_PREFIX, emptyWelcome, madeFromWish, previewErrorMessage, streamPreview, type PoolItem, type WelcomeState } from "./welcome";

const runtime = vi.hoisted(() => ({ platform: "web" }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { get OS() { return runtime.platform; } } }));
vi.mock("./auth", () => ({ API_URL: "https://api.example.test" }));
vi.mock("./storage", () => ({ getSecret: vi.fn(), setSecret: vi.fn() }));

afterEach(() => {
  runtime.platform = "web";
  vi.mocked(streamingFetch).mockReset();
  vi.unstubAllGlobals();
});

const item = (id: string, upfrontCents: number): PoolItem => ({
  id, name: id, kind: "buy", category: "capture", group: "things", upfrontCents,
  recurring: [], status: "estimate", seller: "Typical price", url: "", checkedAt: "2026-10-30T12:00:00Z",
});
/** A server-sent stream of these events. */
const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

describe("this or that from the first wish, over the wire", () => {
  it("sends the cards made from the wish to the preview with their prices, and the pool's by id", async () => {
    const request = vi.fn(async () => sse([{ type: "result", upfrontCents: 1, monthlyRunningCents: 0, everythingBy: "2027-01", largest: null }]));
    vi.stubGlobal("fetch", request);
    const state: WelcomeState = { ...emptyWelcome(), items: [item("leica-q3", 735_000), item(`${PAIR_PREFIX}bentley-mulsanne`, 31_000_000), item("a:maldives", 800_000)] };
    await streamPreview(state, () => undefined);
    const body = JSON.parse(String((request.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.picks).toEqual(["leica-q3", "a:maldives"]);
    expect(body.extras).toEqual([{ name: `${PAIR_PREFIX}bentley-mulsanne`, upfrontCents: 31_000_000, recurring: [] }]);
    expect(madeFromWish({ id: "a:maldives" })).toBe(false);
    expect(madeFromWish({ id: `${PAIR_PREFIX}x` })).toBe(true);
  });

  it("sends no extras when every card is the pool's", async () => {
    const request = vi.fn(async () => sse([]));
    vi.stubGlobal("fetch", request);
    await streamPreview({ ...emptyWelcome(), items: [item("leica-q3", 735_000)] }, () => undefined);
    const body = JSON.parse(String((request.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).not.toHaveProperty("extras");
    expect(body.picks).toEqual(["leica-q3"]);
  });

  it("shows plain connection copy for the native SDK error and retries the same picks", async () => {
    runtime.platform = "ios";
    const failure = new Error("fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)");
    const result = { type: "result", upfrontCents: 735_000, monthlyRunningCents: 0, everythingBy: "2027-01", largest: null };
    const request = vi.mocked(streamingFetch)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(sse([result]) as unknown as Awaited<ReturnType<typeof streamingFetch>>);
    const state = { ...emptyWelcome(), items: [item("leica-q3", 735_000)] };
    const onEvent = vi.fn();
    const message = await streamPreview(state, onEvent).catch(previewErrorMessage);
    expect(message).toBe("Couldn't reach Dandelist. Check your connection.");
    expect(onEvent).not.toHaveBeenCalled();

    await streamPreview(state, onEvent);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).picks)).toEqual([["leica-q3"], ["leica-q3"]]);
    expect(onEvent).toHaveBeenCalledWith(result);
  });

  it.each([
    [400, "Check your picks and try again.", "Check your picks and try again."],
    [429, "The agent is resting until tomorrow.", "The agent is resting until tomorrow."],
    [502, "That upstream trace is private.", "That couldn't start just now. Try again in a moment."],
  ])("returns only safe HTTP error copy for status %i", async (status, detail, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: detail }, { status })));
    const state = { ...emptyWelcome(), items: [item("leica-q3", 735_000)] };
    await expect(streamPreview(state, vi.fn()).catch(previewErrorMessage)).resolves.toBe(message);
  });
});
