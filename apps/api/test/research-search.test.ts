import { describe, expect, it } from "vitest";
import { research, type Draft, type Meta } from "../src/agent/agent";

// Help report 032f4455 smoke (2026-12-09): "Rolex Cosmograph Daytona in Everose" researched with no search at all. The
// model guessed rolex.com, chrono24 and watchfinder addresses, all refused, and the card said no price turned up.
const draft = {
  kind: "buy", name: "Rolex Cosmograph Daytona", sure: true, title: "Rolex Cosmograph Daytona in Everose", worth: "priced", others: [],
  region: "US", summary: "A Rolex Cosmograph Daytona in Everose gold.", typical: 60000, currency: "USD", unknowns: [], specifics: [],
} as unknown as Draft;

const reply = (n: number, calls: { name: string; args: unknown }[] = [], text = "") => ({
  id: `r${n}`, text, citations: [], searchQueries: [], raw: {},
  usage: { inputTokens: 1, outputTokens: 1, searches: 0 },
  functionCalls: calls.map((c, i) => ({ callId: `c${n}-${i}`, name: c.name, arguments: JSON.stringify(c.args) })),
});

const ONE_SEARCH = [{ name: "search_web", args: { thought: "Searching for who sells this Daytona today.", query: "Rolex Daytona 116515LN price" } }];

function run(webSearch?: (q: string) => Promise<{ name: string; url: string }[]>, first = ONE_SEARCH) {
  const bodies: Record<string, any>[] = [];
  const meta: Meta = {
    responses: async (body) => {
      bodies.push(body);
      if (bodies.length === 1) return reply(1, first) as never;
      return reply(bodies.length, [], '{"options":[]}') as never;
    },
  };
  const steps: Record<string, unknown>[] = [];
  const done = research(meta, {
    draft, answers: [], now: () => new Date("2026-12-09T12:00:00Z"), onStep: (s) => void steps.push(s as never),
    fetcher: async () => new Response("", { status: 404 }), deadline: Date.now() + 30_000, ...(webSearch ? { webSearch } : {}),
  }).catch((e) => { console.log("RESEARCH ERR", e?.message, String(e?.stack).slice(0, 400)); return null; });
  return { bodies, steps, done };
}

describe("research searches the web when the hosted search is on", () => {
  it("offers search_web instead of the unfunded web_search, runs it, and hands the model the pages it found", async () => {
    const asked: string[] = [];
    const { bodies, steps, done } = run(async (q) => {
      asked.push(q);
      return [{ name: "Bob's Watches", url: "https://www.bobswatches.com/rolex-daytona-116515ln.html" },
        { name: "Buy Rolex Daytona 116505 Super Clone", url: "https://superclonewatches.com/product/rolex-daytona-116505-super-clone/" }];
    });
    await done;
    expect(bodies[0]!.tools.map((t: { name?: string; type: string }) => t.name ?? t.type)).toEqual(["search_web", "get_page", "fx_rate"]);
    expect(asked).toEqual(["Rolex Daytona 116515LN price"]);
    expect(JSON.stringify(bodies[1]!.input)).toContain("bobswatches.com/rolex-daytona-116515ln.html");
    expect(JSON.stringify(bodies[1]!.input)).not.toContain("superclone");
    expect(steps.some((s) => s.type === "search" && s.query === "Rolex Daytona 116515LN price")).toBe(true);
    expect(String(bodies[0]!.instructions)).toMatch(/search_web/);
  });

  it("runs two searches asked in one turn one after the other, so the second fits the day's search allowance", async () => {
    // Production 2026-12-09: both Rolex searches started in the same millisecond; the second found its $1.26 reservation
    // no longer fit research's share of the day and returned nothing.
    let open = 0, most = 0;
    const asked: string[] = [];
    const { done } = run(async (q) => {
      open++; most = Math.max(most, open); asked.push(q);
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return [{ name: q, url: `https://www.bobswatches.com/${asked.length}` }];
    }, [
      { name: "search_web", args: { thought: "New price.", query: "Daytona 116505 price" } },
      { name: "search_web", args: { thought: "Dealer price.", query: "116505 dealer price" } },
    ]);
    await done;
    expect(asked).toEqual(["Daytona 116505 price", "116505 dealer price"]);
    expect(most).toBe(1);
  });

  it("keeps the old tools when there is no hosted search", async () => {
    const { bodies, done } = run();
    await done;
    expect(bodies[0]!.tools.map((t: { name?: string; type: string }) => t.name ?? t.type)).toEqual(["web_search", "get_page", "fx_rate"]);
  });
});
