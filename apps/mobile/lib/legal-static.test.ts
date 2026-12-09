import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { PUBLISHED_PRIVACY, PUBLISHED_PRIVACY_UPDATED, PUBLISHED_TERMS, PUBLISHED_TERMS_UPDATED } from "./legal-published";
const { writeLegal } = createRequire(import.meta.url)("../scripts/export-legal.cjs");
const unescape = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
it("MG0197 exported HTML contains exactly the published visible text with no JavaScript", () => {
  const dir = mkdtempSync(resolve(__dirname, "../.mg0197-legal-"));
  try {
    writeLegal(dir);
    const deletion = PUBLISHED_PRIVACY.filter(s => s.id === "deletion");
    const docs = [
      ["privacy.html", "Privacy", PUBLISHED_PRIVACY_UPDATED, PUBLISHED_PRIVACY],
      ["terms.html", "Terms", PUBLISHED_TERMS_UPDATED, PUBLISHED_TERMS],
      ["delete-account.html", deletion[0]!.heading, PUBLISHED_PRIVACY_UPDATED, deletion],
    ] as const;
    for (const [name, title, date, sections] of docs) {
      const html = readFileSync(resolve(dir, name), "utf8");
      expect(html).not.toMatch(/<script|\bon\w+=|javascript:/i);
      const body = html.match(/<body>([\s\S]*?)<\/body>/)![1]!;
      const visible = [...body.matchAll(/<(h1|h2|p)>([\s\S]*?)<\/\1>/g)].map(m => unescape(m[2]!));
      expect(visible).toEqual([title, date, ...sections.flatMap(s => [s.heading, ...s.body])]);
    }
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8"));
    expect(pkg.scripts["export:web"]).toContain("node scripts/export-legal.cjs");
    expect(readFileSync(resolve(__dirname, "../scripts/deploy-web.mjs"), "utf8")).toContain('run("node scripts/export-legal.cjs")');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("exports the membership legal text, exactly as the in-app pages show it, once the server says membership is on", async () => {
  const { PRIVACY, PRIVACY_UPDATED, TERMS, TERMS_UPDATED } = await import("./legal");
  const { legalDocuments } = await import("./drafts/legal");
  const shown = legalDocuments(false, true);
  expect(shown.map(d => d.updated)).toEqual([PRIVACY_UPDATED, TERMS_UPDATED]);
  const dir = mkdtempSync(resolve(__dirname, "../.legal-membership-"));
  try {
    writeLegal(dir, { membership: true });
    const deletion = PRIVACY.filter(s => s.id === "deletion");
    const docs = [
      ["privacy.html", "Privacy", PRIVACY_UPDATED, PRIVACY],
      ["terms.html", "Terms", TERMS_UPDATED, TERMS],
      ["delete-account.html", deletion[0]!.heading, PRIVACY_UPDATED, deletion],
    ] as const;
    for (const [name, title, date, sections] of docs) {
      const html = readFileSync(resolve(dir, name), "utf8");
      expect(html).not.toMatch(/<script|\bon\w+=|javascript:/i);
      const body = html.match(/<body>([\s\S]*?)<\/body>/)![1]!;
      const visible = [...body.matchAll(/<(h1|h2|p)>([\s\S]*?)<\/\1>/g)].map(m => unescape(m[2]!));
      expect(visible).toEqual([title, date, ...sections.flatMap(s => [s.heading, ...s.body])]);
    }
    expect(readFileSync(resolve(dir, "terms.html"), "utf8")).toMatch(/renew automatically/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("keeps the published legal text when membership is off, missing or unreadable", () => {
  const { membershipLive } = createRequire(import.meta.url)("../scripts/export-legal.cjs");
  expect(membershipLive({ membership: true })).toBe(true);
  for (const body of [{ membership: false }, {}, null, "not json", { membership: "true" }]) expect(membershipLive(body)).toBe(false);
});
