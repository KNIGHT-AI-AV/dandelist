import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, it } from "vitest";

const { ROOT, SOURCES, RECEIPT, scan, manifest, chunks, extract, apply, verify, sha256, delimiter } = createRequire(import.meta.url)("../../../scripts/copy-clean/core.mjs");
const scratch = join(ROOT, ".mg0180", "mg0182-tests");
mkdirSync(scratch, { recursive: true });
const fixtures: string[] = [];
function fixture() {
  const root = mkdtempSync(join(scratch, "fixture-")), dir = join(root, "batches");
  fixtures.push(root);
  for (const source of SOURCES) { mkdirSync(resolve(root, source, ".."), { recursive: true }); cpSync(join(ROOT, source), join(root, source)); }
  // Fixtures always begin at the uncleaned state, even after real Part B receipts arrive.
  for (const source of SOURCES) writeFileSync(join(root, source), readFileSync(join(root, source), "utf8").replaceAll('"CLEANED"', '"UNCLEANED"'));
  return { root, dir };
}
afterEach(() => { for (const root of fixtures.splice(0)) { expect(resolve(root).startsWith(resolve(scratch) + sep)).toBe(true); rmSync(root, { recursive: true, force: true }); } });

/** Test-only simulation of the eight ON transformations. This is NOT aitextclean cleaning or evidence. */
function simulateSettings(text: string) {
  return text.replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[\u00a0\u202f]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/\u2026/g, "...").replace(/[\t ]+$/gm, "").replace(/\*/g, "").replace(/^ {0,3}#{1,6}[\t ]+/gm, "");
}
function outputs(root: string, dir: string) {
  extract(root, dir);
  for (const name of readdirSync(dir).filter(n => /^chunk-/.test(n))) writeFileSync(join(dir, name.replace("chunk-", "cleaned-")), simulateSettings(readFileSync(join(dir, name), "utf8")));
}
const sourceBytes = (root: string) => SOURCES.map((s: string) => readFileSync(join(root, s), "utf8"));
const edit = (root: string, source: string, change: (s: string) => string) => writeFileSync(join(root, source), change(readFileSync(join(root, source), "utf8")));

it("extracts every production JSON key, API sentence, email subject/body/price, legal paragraph/heading/date and store draft", () => {
  const items = manifest(ROOT), mobile = JSON.parse(readFileSync(join(ROOT, SOURCES[0]), "utf8"));
  expect(items.filter((i: any) => i.source === SOURCES[0]).map((i: any) => i.key)).toEqual(Object.keys(mobile).filter(k => k !== "status"));
  expect(items.filter((i: any) => i.source === SOURCES[1])).toHaveLength(11);
  // Eight email units: the yearly-renewal subject and body went with the annual plan (no new annual sales).
  expect(items.filter((i: any) => i.source === SOURCES[2])).toHaveLength(8);
  expect(items.some((i: any) => i.key === "CHAT_CONTINUITY_PRIVACY")).toBe(true);
  expect(items.filter((i: any) => i.source === SOURCES[4])).toHaveLength(5);
  expect(items.some((i: any) => /preview|STATUS/.test(i.key))).toBe(false);
  for (const item of items) expect(item.sha256).toBe(sha256(item.text));
});
it("all chunks are <= 8000 UTF-8 bytes and characters and preserve manifest order", () => {
  const items = manifest(ROOT), batches = chunks(items);
  for (const text of batches) { expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8000); expect([...text].length).toBeLessThanOrEqual(8000); }
  expect(batches.join("").match(/DL\d{4}/g)).toEqual(items.map((i: any) => i.id));
});
it("keeps contact data out of every current manifest item and chunk", () => {
  const items = manifest(ROOT);
  for (const item of items) expect(item.text, `${item.source}:${item.key}`).not.toContain("@");
  for (const batch of chunks(items)) expect(batch).not.toContain("@");
  expect(items.filter((item: any) => item.text.includes("{supportEmail}")).map((item: any) => item.key))
    .toEqual(["PRIVACY.7.body.2", "PRIVACY.8.body.0", "TERMS.6.body.0"]);
});
it.each((SOURCES as string[]).flatMap(source => ["owner@example.invalid", "@knightaiav.com"].map(contact => [source, contact])))
  ("extraction rejects contact data in %s (%s) before creating or replacing output", (source, contact) => {
    const { root, dir } = fixture();
    extract(root, dir);
    const before = readdirSync(dir).map(name => [name, readFileSync(join(dir, name), "utf8")]);
    const item = scan(root).items.find((item: any) => item.source === source);
    edit(root, source, text => text.slice(0, item.start) + JSON.stringify(item.text + " " + contact) + text.slice(item.end));
    expect(() => extract(root, dir)).toThrow(/email address or domain.*use \{supportEmail\}/);
    expect(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), "utf8")])).toEqual(before);
    const fresh = join(root, "never-created");
    expect(() => extract(root, fresh)).toThrow(/email address or domain/);
    expect(existsSync(fresh)).toBe(false);
  });
it("test-only transformations exercise all eight ON settings, leaving lookalikes, Unicode forms, middle dot and chevron alone", () => {
  expect(simulateSettings('# **A\u200b\u00a0“quote”—it’s…**  \nTrial · {days} › А e\u0301')).toBe('A "quote"-it\'s...\nTrial · {days} › А e\u0301');
  expect(simulateSettings(delimiter("DL0001"))).toBe(delimiter("DL0001"));
});
it("offline round trip: extract, simulate eight settings, apply verbatim and verify complete receipts", () => {
  const { root, dir } = fixture();
  edit(root, SOURCES[0], s => { const copy = JSON.parse(s); copy.title = '# **Room\u200b\u00a0“for”—wishes…**  \nTrial · {days} › А e\u0301'; return JSON.stringify(copy, null, 2); });
  const before = manifest(root); outputs(root, dir);
  expect(apply(root, dir)).toEqual({ status: "CLEANED", count: before.length });
  const after = manifest(root);
  expect(after.map((x: any) => x.text)).toEqual(before.map((x: any) => simulateSettings(x.text).trim()));
  expect(verify(root)).toEqual({ status: "CLEANED", count: before.length });
  expect(JSON.parse(readFileSync(join(root, RECEIPT), "utf8")).items).toEqual(before.map((x: any, i: number) => ({ id: x.id, source: x.source, key: x.key, inputSha256: x.sha256, cleanedSha256: after[i].sha256 })));
  const emailSource = readFileSync(join(root, SOURCES[2]), "utf8");
  expect(emailSource).toContain("${date}"); expect(emailSource).toContain("${price}");
});
it.each(["missing delimiter", "reordered items", "altered placeholder", "reordered placeholders", "added placeholder", "stray brace", "duplicate id", "lost middle dot", "lost chevron", "extra text", "empty item"])("rejects %s and writes no sources or receipt", problem => {
  const { root, dir } = fixture(); outputs(root, dir); const before = sourceBytes(root);
  const file = join(dir, "cleaned-01.txt"), text = readFileSync(file, "utf8");
  const ids = [...text.matchAll(/DL\d{4}/g)].map(m => m[0]);
  let damaged = text;
  if (problem === "missing delimiter") damaged = text.replace(delimiter(ids[0]!), "");
  if (problem === "reordered items") damaged = text.replace(ids[0]!, "TEMP").replace(ids[1]!, ids[0]!).replace("TEMP", ids[1]!);
  if (problem === "altered placeholder") damaged = text.replace("{left}", "{remaining}");
  if (problem === "reordered placeholders") damaged = text.replace("{left} of {cap}", "{cap} of {left}");
  if (problem === "added placeholder") damaged = text.replace("{left}", "{left}{new}");
  if (problem === "stray brace") damaged = text.replace("{left}", "{left}{");
  if (problem === "duplicate id") damaged = text.replace(ids[1]!, ids[0]!);
  if (problem === "lost middle dot") damaged = text.replace("·", "-");
  if (problem === "lost chevron") damaged = text.replace("›", ">");
  if (problem === "extra text") damaged = "Unexpected introduction\n" + text;
  if (problem === "empty item") damaged = text.replace(/(\[DANDELIST_COPY DL\d{4}\])\n[^\n]+/, "$1\n");
  expect(damaged).not.toBe(text); writeFileSync(file, damaged);
  expect(() => apply(root, dir)).toThrow(/COPY RECEIPT/); expect(sourceBytes(root)).toEqual(before);
  expect(() => readFileSync(join(root, RECEIPT))).toThrow();
});
it.each(["missing chunk", "extra chunk", "late mismatch"])("validates every chunk before writing: %s", problem => {
  const { root, dir } = fixture(); outputs(root, dir); const before = sourceBytes(root);
  if (problem === "missing chunk") rmSync(join(dir, "cleaned-02.txt"));
  if (problem === "extra chunk") writeFileSync(join(dir, "cleaned-99.txt"), "extra");
  if (problem === "late mismatch") edit(dir, "cleaned-03.txt", s => s.replace(/DL\d{4}/, "DL9999"));
  expect(() => apply(root, dir)).toThrow(); expect(sourceBytes(root)).toEqual(before);
});
it("refuses stale source and tampered manifest hashes without writes", () => {
  const { root, dir } = fixture(); outputs(root, dir);
  edit(root, SOURCES[0], s => s.replace('"Room for your wishes."', '"Changed after extraction."'));
  const before = sourceBytes(root); expect(() => apply(root, dir)).toThrow(/stale/); expect(sourceBytes(root)).toEqual(before);
});
it("refuses manifest tampering", () => {
  const { root, dir } = fixture(); outputs(root, dir);
  edit(dir, "to-clean.json", s => { const m = JSON.parse(s); m[0].sha256 = "0".repeat(64); return JSON.stringify(m); });
  const before = sourceBytes(root); expect(() => apply(root, dir)).toThrow(/altered/); expect(sourceBytes(root)).toEqual(before);
});
it("receipt mismatch after editing one string forces re-clean even if statuses are reset", () => {
  const { root, dir } = fixture(); outputs(root, dir); apply(root, dir);
  edit(root, SOURCES[0], s => s.replace('"Room for your wishes."', '"Changed after receipt."'));
  expect(() => verify(root)).toThrow(/hash mismatch/);
  for (const source of SOURCES) edit(root, source, s => s.replaceAll('"CLEANED"', '"UNCLEANED"'));
  expect(() => verify(root)).toThrow();
});
it.each(SOURCES as string[])("status flipping early fails before Part B: %s", source => {
  const { root } = fixture(); expect(verify(root).status).toBe("UNCLEANED");
  edit(root, source, s => s.replace('"UNCLEANED"', '"CLEANED"'));
  expect(() => verify(root)).toThrow(/status flipped/);
});
it.each(["partial", "duplicate", "wrong version", "wrong hash"])("receipt coverage rejects %s", problem => {
  const { root, dir } = fixture(); outputs(root, dir); apply(root, dir);
  edit(root, RECEIPT, s => { const r = JSON.parse(s); if (problem === "partial") r.items.pop(); if (problem === "duplicate") r.items[1] = r.items[0]; if (problem === "wrong version") r.version = 99; if (problem === "wrong hash") r.items[0].cleanedSha256 = "0".repeat(64); return JSON.stringify(r); });
  expect(() => verify(root)).toThrow();
});
it("extract will not overwrite a directory holding Part B output", () => {
  const { root, dir } = fixture(); outputs(root, dir);
  const before = readFileSync(join(dir, "to-clean.json"), "utf8");
  expect(() => extract(root, dir)).toThrow(/already exist/); expect(readFileSync(join(dir, "to-clean.json"), "utf8")).toBe(before);
});
it("rejects changing the support email placeholder without writing sources or a receipt", () => {
  const { root, dir } = fixture(); outputs(root, dir);
  const before = sourceBytes(root);
  const name = readdirSync(dir).find(name => /^cleaned-/.test(name) && readFileSync(join(dir, name), "utf8").includes("{supportEmail}"))!;
  edit(dir, name, text => text.replace("{supportEmail}", "{contactEmail}"));
  expect(() => apply(root, dir)).toThrow(/placeholder mismatch/);
  expect(sourceBytes(root)).toEqual(before);
  expect(existsSync(join(root, RECEIPT))).toBe(false);
});
