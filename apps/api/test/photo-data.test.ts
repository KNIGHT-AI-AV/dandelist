import { describe, expect, it, vi } from "vitest";

// Every host resolves to a public documentation address, so no test touches real DNS.
vi.mock("node:dns/promises", async (importOriginal) => ({ ...(await importOriginal<object>()), lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
import { CLAUDE_IMAGE_BYTES, photoData } from "../src/agent/media";

const jpeg = (bytes: number) => new Response(new Uint8Array(bytes).fill(7), { status: 200, headers: { "content-type": "image/jpeg" } });
const typed = (type: string, bytes = 2048) => new Response(new Uint8Array(bytes).fill(7), { status: 200, headers: { "content-type": type } });

function web(answer: (url: string, accept: string) => Response) {
  const asked: { url: string; accept: string }[] = [];
  const fetcher = (async (u: string | URL, init?: RequestInit) => {
    const accept = new Headers(init?.headers).get("accept") ?? "";
    asked.push({ url: String(u), accept });
    return answer(String(u), accept);
  }) as unknown as typeof fetch;
  return { asked, fetcher };
}

describe("photoData, the bytes a vision check is sent", () => {
  it("never asks for or keeps a picture Claude can't read (AVIF), and asks a Shopify store for a JPEG instead", async () => {
    const url = "https://www.watchesofswitzerland.com/cdn/shop/files/m228235-0055.avif?v=1";
    const w = web((u) => (u.includes("format=pjpg") ? jpeg(4096) : typed("image/avif")));
    const data = await photoData(url, w.fetcher);
    expect(data?.startsWith("data:image/jpeg;base64,")).toBe(true);
    for (const a of w.asked) expect(a.accept).not.toMatch(/avif|image\/\*/);
    expect(w.asked[0]!.url).toContain("format=pjpg");
  });

  it("takes a Flickr photo at 1024 px rather than its multi-megabyte original", async () => {
    const original = "https://live.staticflickr.com/65535/52811234567_abcdef1234_o.jpg";
    const w = web((u) => (u.endsWith("_b.jpg") ? jpeg(300_000) : jpeg(6_000_000)));
    const data = await photoData(original, w.fetcher);
    expect(w.asked[0]!.url).toBe("https://live.staticflickr.com/65535/52811234567_abcdef1234_b.jpg");
    expect(data && data.length * 0.75).toBeLessThan(CLAUDE_IMAGE_BYTES);
  });

  it("sends nothing heavier than Claude's limit: an oversized picture with no smaller rendering comes back null", async () => {
    expect(CLAUDE_IMAGE_BYTES).toBeLessThanOrEqual(3.7 * 1024 * 1024);
    const w = web(() => jpeg(CLAUDE_IMAGE_BYTES + 10_000));
    expect(await photoData("https://images.example.com/big.jpg", w.fetcher)).toBeNull();
  });

  it("keeps a picture Claude reads as it came", async () => {
    const w = web(() => typed("image/webp", 9000));
    expect((await photoData("https://images.example.com/a.webp", w.fetcher))?.startsWith("data:image/webp;base64,")).toBe(true);
  });
});
