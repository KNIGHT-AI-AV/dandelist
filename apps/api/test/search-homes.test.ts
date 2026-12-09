import { describe, expect, it } from "vitest";
import { NO_READ_HOSTS, homesFromAnswer } from "../src/dream/search-homes";

const HOMES = "https://www.homes.com/austin-tx/3-bedroom/";
const REDFIN = "https://www.redfin.com/city/30818/TX/Austin/3-bedrooms";
const cite = (text: string, url: string) => ({ type: "output_text", text, annotations: [{ type: "url_citation", url }] });
const plain = (text: string) => ({ type: "output_text", text, annotations: [] });
// The shape ClaudeClient gives a cited answer: one output_text per Claude text block (production test, 2026-12-09).
const answer = (...content: object[]) => ({ output: [{ type: "web_search_call", id: "s" }, { type: "message", role: "assistant", content }] });
const searched = new Set([HOMES, REDFIN]);
const sourceOf = (u: string) => (searched.has(u) ? u : undefined);

describe("homes read from Claude's cited search answer (owner's pick, 2026-12-09)", () => {
  it("keeps each cited home with its price, beds, baths and size", () => {
    const raw = answer(
      plain("Here are the homes for sale:\n\n- "),
      cite("7200 Cordoba Dr, Austin, TX 78724", HOMES),
      plain(" is listed at $699,999 (3 beds), per Homes.com.\n- "),
      cite("11808 Arnold Ln, Austin, TX 78748", REDFIN),
      plain(" is listed at $649,000 (3 beds, 3 baths, 2,469 sq ft), per Redfin.\n"),
    );
    expect(homesFromAnswer(raw, sourceOf)).toEqual([
      { name: "7200 Cordoba Dr, Austin, TX 78724", url: HOMES, home: { address: "7200 Cordoba Dr, Austin, TX 78724", price: 699_999, beds: 3 } },
      { name: "11808 Arnold Ln, Austin, TX 78748", url: REDFIN, home: { address: "11808 Arnold Ln, Austin, TX 78748", price: 649_000, beds: 3, baths: 3, sqft: 2469 } },
    ]);
  });

  it("drops a home whose citation the search never returned, or that cites nothing", () => {
    const raw = answer(
      plain("- "), cite("1 Main St, Austin, TX 78701", "https://example.com/made-up"), plain(" is $500,000.\n- 2 Oak St, Austin, TX 78702 is $600,000.\n"),
    );
    expect(homesFromAnswer(raw, sourceOf)).toEqual([]);
  });

  it("drops rentals, sold homes, lines without a price and repeats of the same address", () => {
    const raw = answer(
      plain("- "), cite("3 Elm St, Austin, TX 78703", HOMES), plain(" rents for $2,400/mo.\n- "),
      cite("4 Ash St, Austin, TX 78704", HOMES), plain(" sold for $410,000.\n- "),
      cite("5 Fir St, Austin, TX 78705", HOMES), plain(": price not stated, 3 beds.\n- "),
      cite("6 Yew St, Austin, TX 78706", HOMES), plain(" is $1.2M.\n- "),
      cite("6 Yew St, Austin, TX 78706", REDFIN), plain(" is $1,200,000.\n"),
    );
    expect(homesFromAnswer(raw, sourceOf).map((r) => [r.home.address, r.home.price, r.url])).toEqual([["6 Yew St, Austin, TX 78706", 1_200_000, HOMES]]);
  });

  it("never reads the portals whose terms forbid it, and still reads other sites", () => {
    for (const host of ["www.zillow.com", "zillow.com", "www.trulia.com", "www.realtor.com", "www.redfin.com", "www.homes.com", "www.compass.com"]) {
      expect(NO_READ_HOSTS.test(host)).toBe(true);
    }
    for (const host of ["www.kw.com", "smarthomes.com", "example.com", "www.century21.com"]) expect(NO_READ_HOSTS.test(host)).toBe(false);
  });
});
