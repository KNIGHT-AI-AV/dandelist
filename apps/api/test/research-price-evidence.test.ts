import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { HAIKU_MODEL } from "@dandelist/meta";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { PriceOption } from "../src/agent/agent";
import { migrate, type Db } from "../src/db";
import type { NoMetaPolicy } from "../src/inference-policy";
import { accepted } from "./consent-helper";

vi.mock("node:dns/promises", async (original) => ({
  ...(await original<object>()),
  lookup: async () => [{ address: "93.184.215.14", family: 4 }],
}));

const clock = new Date("2026-11-30T06:00:00Z");
const policy: NoMetaPolicy = {
  provider: "anthropic-api", billingAccountId: "synthetic-org", modelId: HAIKU_MODEL,
  funding: {
    verified: true, provider: "anthropic-api", billingAccountId: "synthetic-org", receiptId: "synthetic-fixture",
    modelIds: [HAIKU_MODEL], capabilities: ["text", "vision", "app-tools", "web-search"],
    checkedAtMs: clock.getTime() - 1_000, expiresAtMs: clock.getTime() + 60_000, eligibleRemainingUsd: 999.99, paymentMethodOnFile: false, workspaceMonthlyCapUsd: 25, keyExpiresAtMs: clock.getTime() + 120_000,
  },
  limits: { callUsd: 0.05, dailyUsd: 0.8, totalUsd: 125, monthlyUsd: 25, inputBytes: 8_388_608, outputTokens: 2048, toolCalls: 8 },
};

type SellerPage = {
  name: string; url: string; seller: string; shown: number; quoted: number; priceCurrency: string;
  quotedCurrency: string; availability?: string | null; description?: string; prompt?: string; wanted?: string;
  details?: { name: string; value: string }[];
  expectedVerified: boolean;
};

const stock = (status: string) => "https://schema.org/" + status;
const pages: SellerPage[] = [
  {
    name: "Garmin Forerunner 255", url: "https://www.garmin.com/en-US/p/780139/", seller: "Garmin",
    shown: 349.99, quoted: 349.99, priceCurrency: "USD", quotedCurrency: "USD",
    availability: stock("Discontinued"), description: "This model has been discontinued.", expectedVerified: false,
  },
  {
    name: "Leica Q3", wanted: "Leica Q3 43", url: "https://www.leicacamerausa.com/q3", seller: "Leica Camera",
    prompt: "A new Leica Q3 43 in black from an authorized seller in the United States, camera only.",
    shown: 6295, quoted: 6295, priceCurrency: "USD", quotedCurrency: "USD",
    description: "For the Leica Q3 43, see the other model.", expectedVerified: false,
  },
  {
    name: "Sony WH-1000XM6 Black", url: "https://www.sony.com/electronics/headphones/wh-1000xm6", seller: "Sony",
    prompt: "A new pair of Sony WH-1000XM6 over-ear headphones in black for delivery to Los Angeles, California.",
    shown: 449, quoted: 449, priceCurrency: "CAD", quotedCurrency: "USD", expectedVerified: false,
  },
  {
    name: "Alder X Camera", url: "https://www.alder.example/x", seller: "Alder",
    shown: 2200, quoted: 2200, priceCurrency: "USD", quotedCurrency: "USD",
    availability: null, description: "Check availability.", expectedVerified: false,
  },
  {
    name: "Alder X Camera Silver", url: "https://www.alder.example/x-silver", seller: "Alder",
    wanted: "Alder X Camera", details: [{ name: "color", value: "black" }],
    shown: 2200, quoted: 2200, priceCurrency: "USD", quotedCurrency: "USD",
    description: "The Alder X Camera also comes in Black.", expectedVerified: false,
  },
  {
    name: "Leica Q3 43 Protective Case", wanted: "Leica Q3 43",
    url: "https://www.leicacamerausa.com/q3-43-protective-case", seller: "Leica Camera",
    prompt: "A new Leica Q3 43 in black from an authorized seller in the United States, camera only.",
    shown: 185, quoted: 185, priceCurrency: "USD", quotedCurrency: "USD", expectedVerified: false,
  },
  {
    name: "Leica Q3 43 Protective Case", url: "https://www.leicacamerausa.com/q3-43-protective-case", seller: "Leica Camera",
    prompt: "A new Leica Q3 43 protective case, case only.",
    shown: 185, quoted: 185, priceCurrency: "USD", quotedCurrency: "USD", expectedVerified: true,
  },
  {
    name: "Raspberry Pi Pico RP2040", url: "https://www.adafruit.com/product/4864", seller: "Adafruit",
    shown: 4, quoted: 4, priceCurrency: "USD", quotedCurrency: "USD", expectedVerified: true,
  },
];

function sellerHtml(page: SellerPage) {
  const product = {
    "@context": "https://schema.org", "@type": "Product", name: page.name,
    offers: {
      "@type": "Offer", price: page.shown, priceCurrency: page.priceCurrency, url: page.url,
      availability: page.availability === null ? undefined : page.availability ?? stock("InStock"),
    },
  };
  return '<html><head><title>' + page.name + '</title><script type="application/ld+json">' + JSON.stringify(product) +
    "</script></head><body><h1>" + page.name + "</h1><p>Price: " + page.priceCurrency + " " + page.shown +
    "</p><p>" + (page.description ?? "In stock") + "</p></body></html>";
}

type Run = { id: string; status: string; result?: { provisional: boolean; options: PriceOption[] } };

it.each(pages)("$name typed research checks the cited price before verification ($expectedVerified)", async (page) => {
  const pg = new PGlite();
  const db: Db = { query: (q, p) => pg.query(q, p) as never, exec: (q) => pg.exec(q) };
  const calls: string[] = [];
  const reads: string[] = [];
  let releaseFinal: () => void = () => undefined;
  const waitForProvisional = new Promise<void>((resolve) => { releaseFinal = resolve; });
  const wanted = page.wanted ?? page.name;
  const prompt = page.prompt ?? "A new " + wanted + " in the United States.";
  const mail: string[] = [];
  const rawFixture = page.seller === "Adafruit" && process.env.DANDELIST_RECORDED_SELLER_HTML;
  const rawBytes = rawFixture ? await readFile(rawFixture) : undefined;
  if (rawBytes) expect(createHash("sha256").update(rawBytes).digest("hex")).toBe("eac6e85d32abf0a93e3e26c8d8b2a0c17a60ee3714472d673b9feedc9ccfd58c");
  const html = rawBytes?.toString("utf8") ?? sellerHtml(page);

  try {
    await migrate(db);
    const app = createApp({
      db, now: () => clock, jwtSecret: "synthetic-only-secret-32-characters-long", codePepper: "synthetic-only-pepper",
      mailer: { sendCode: async (_to, code) => { mail.push(code); } }, webOrigins: [], archive: null,
      inference: {
        apiKey: "synthetic-key", keyOrganizationVerified: true, policy,
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          expect(url).toBe("https://api.anthropic.com/v1/messages?beta=true");
          const request = JSON.parse(String(init?.body));
          expect(request.tools?.some((tool: { name: string }) => tool.name === "web_search") ?? false).toBe(false);
          const shape = request.output_config?.format?.schema?.properties ?? {};
          let phase = "other";
          let text = "See the seller's stated price.";
          if ("title" in shape && "specifics" in shape) {
            phase = "draft";
            expect(JSON.stringify(request.messages)).toContain(prompt);
            text = JSON.stringify({ title: wanted, name: wanted, sure: true, others: [], candidates: [], kind: "buy",
              summary: prompt, specifics: page.details ?? [], region: "US", currency: "USD", unknowns: [], worth: "priced", amount: 0, line: "" });
          } else if ("questions" in shape) {
            phase = "questions";
            text = JSON.stringify({ questions: [] });
          } else if ("options" in shape) {
            phase = "full";
            await waitForProvisional;
            text = JSON.stringify({
              options: [{ label: wanted, seller: page.seller, url: page.url, currency: page.quotedCurrency,
                price: page.quoted, recurring: [], parts: [], evidence: page.quotedCurrency + " " + page.quoted, confidence: "high" }],
              note: "", media: { kind: "product", subject: wanted, generation: "", noun: "" },
            });
          } else if (String(request.system).includes("You find, fast")) {
            phase = "fast";
            text = page.url + " | " + page.quoted + " | " + page.quotedCurrency;
          } else if ("articles" in shape) {
            phase = "photo";
            text = JSON.stringify({ articles: [], commons: "", web: "", kind: "product" });
          }
          calls.push(phase);
          return Response.json({ id: "msg_synthetic_" + calls.length, type: "message", role: "assistant", model: HAIKU_MODEL,
            content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
            usage: { input_tokens: 2_000, output_tokens: 200 } });
        },
      },
      webFetch: async (input) => {
        const url = String(input);
        reads.push(url);
        if (url === page.url) return new Response(html, { headers: { "content-type": "text/html" } });
        if (url.startsWith("https://api.frankfurter.dev/")) return Response.json({ date: "2026-11-30", rates: { USD: 0.73 } });
        return new Response("", { status: 404 });
      },
    });

    const call = (path: string, body?: unknown, token = "") => app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const email = "synthetic-research@example.com";
    expect((await call("/auth/email/start", { email })).ok).toBe(true);
    const auth = (await (await call("/auth/email/verify", { email, code: mail.at(-1) })).json()) as { accessToken: string; user: { id: string } };
    const token = await accepted(app, auth.accessToken);
    const oldKey = createHash("sha256").update(JSON.stringify(["text", prompt.toLowerCase(), []])).digest("hex");
    const previous = await db.query<{ id: string }>(
      `insert into agent_runs (user_id, cache_key, status, draft, answers, result, created_at, updated_at)
       values ($1, $2, 'done', '{"kind":"buy"}', '[]', '{"previous":true}', $3, $3) returning id`,
      [auth.user.id, oldKey, clock.toISOString()],
    );
    const start = await call("/agent/runs", { text: prompt }, token);
    expect(start.status).toBe(202);
    const { run: initial } = (await start.json()) as { run: Run };
    expect(initial.id).not.toBe(previous.rows[0]?.id);
    const poll = async () => ((await (await call("/agent/runs/" + initial.id, undefined, token)).json()) as { run: Run }).run;
    let first: Run | undefined;
    for (let i = 0; i < 80; i++) {
      const next = await poll();
      if (next.result?.provisional && next.result.options.length) { first = next; break; }
      await setTimeout(12);
    }
    releaseFinal();
    let final = await poll();
    for (let i = 0; i < 120 && final.status === "running"; i++) {
      await setTimeout(12);
      final = await poll();
    }

    const view = (options: PriceOption[] = []) => options.map(({ label, status, source }) => ({ label, status, price: source.price, currency: source.currency }));
    console.info("typed research evidence", JSON.stringify({
      seller: page.seller, frozenPublicHtml: !!rawBytes, phases: calls, sellerReads: reads.filter((u) => u === page.url).length,
      first: view(first?.result?.options), final: view(final.result?.options), outcome: final.status,
    }));
    expect(calls).toEqual(expect.arrayContaining(["draft", "fast", "full"]));
    expect(reads.filter((url) => url === page.url).length).toBeGreaterThanOrEqual(2);
    expect(final.status).toBe("done");
    expect(final.result?.options.length).toBeGreaterThan(0);
    expect(first?.result?.options.length).toBeGreaterThan(0);
    const unsupported = (o: PriceOption) => o.status === "verified" &&
      (!page.expectedVerified && (page.quotedCurrency === page.priceCurrency || o.source.currency === page.quotedCurrency));
    expect(view(first?.result?.options.filter(unsupported))).toEqual([]);
    expect(view(final.result?.options.filter(unsupported))).toEqual([]);
    if (page.expectedVerified) {
      const exact = { label: wanted, status: "verified", price: page.shown, currency: page.priceCurrency };
      expect(view(first?.result?.options)).toContainEqual(exact);
      expect(view(final.result?.options)).toContainEqual(exact);
    }
    if (page.priceCurrency !== page.quotedCurrency) expect(final.result?.options[0]).toMatchObject({
      status: "verified", source: { price: 449, currency: "CAD", rate: 0.73, rateDate: "2026-11-30" }, upfrontCents: 32_777,
    });
    const callsBeforeRepeat = calls.length;
    const repeat = await call("/agent/runs", { text: prompt }, token);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({ run: { id: initial.id, cached: true } });
    expect(calls).toHaveLength(callsBeforeRepeat);
    const original = await db.query("select result from agent_runs where id = $1", [previous.rows[0]?.id]);
    expect(original.rows).toEqual([{ result: { previous: true } }]);
  } finally {
    releaseFinal();
    await pg.close();
  }
}, 15_000);
