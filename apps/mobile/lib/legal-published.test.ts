import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { URL,fileURLToPath } from "node:url";
import { describe,expect,it } from "vitest";
import type { LegalDocument } from "../components/legal";
import { legalDocuments,publishedLegalDocuments } from "./drafts/legal";
import { PRIVACY,TERMS,SUPPORT_EMAIL,renderLegalText } from "./legal";
import * as published from "./legal-published";

/**
 * The published legal text is pinned to the live web bundle, commit 331c2f56ffe33ec70f00fc30b5932dfdb1c74609. Each hash
 * was taken from git's own copy of that commit, not from this code: `git show 331c2f5:apps/mobile/lib/legal.ts`,
 * `.../lib/drafts/legal.ts` and `.../lib/drafts/copy.json`, transpiled and evaluated, then
 * sha256(JSON.stringify(value)). Any edit to the published text, its composition or the shared history draft fails
 * here: changed wording is new text and has to go through a cleaning round in lib/legal.ts instead.
 */
const AT_331C2F5={
  /** {privacyUpdated,privacy,termsUpdated,terms,chatContinuityPrivacy}: the file's exports. */
  exports:"c62d960b12105552e4950f514927907db49b124df50b1f78a5782bb02a88b992",
  /** That commit's legalDocuments(false): what /legal showed with the server's chat history off. */
  historyOff:"161eb88dabac422dba8f023627ccbf6c3395cd92b35b120fab909e0b92b749f2",
  /** That commit's legalDocuments(true): with chat history on (its Terms date came from the history draft). */
  historyOn:"2b7a527a73db8e5476cdea300976fc8b63bfbc5009f91637258d0a86f8487a65",
};
const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
/** What the legal page puts on screen: each paragraph through the shared renderer (components/legal.tsx). */
const rendered=(docs:LegalDocument[])=>docs.map(d=>({...d,sections:d.sections.map(s=>({...s,body:s.body.map(renderLegalText)}))}));
const paragraphs=(docs:LegalDocument[])=>rendered(docs).flatMap(d=>d.sections.flatMap(s=>s.body));

describe("the published legal text",()=>{
  it("is byte-identical to the live bundle's legal.ts",()=>{
    expect(sha({privacyUpdated:published.PUBLISHED_PRIVACY_UPDATED,privacy:published.PUBLISHED_PRIVACY,termsUpdated:published.PUBLISHED_TERMS_UPDATED,terms:published.PUBLISHED_TERMS,chatContinuityPrivacy:published.PUBLISHED_CHAT_CONTINUITY_PRIVACY})).toBe(AT_331C2F5.exports);
  });

  it.each([[false,"historyOff"],[true,"historyOn"]] as const)("renders exactly what the live bundle showed with chat history %s",(history,pin)=>{
    expect(sha(rendered(publishedLegalDocuments(history)))).toBe(AT_331C2F5[pin]);
    // The renderer changes nothing in it: the address was written out in full before the placeholder existed.
    expect(rendered(publishedLegalDocuments(history))).toEqual(publishedLegalDocuments(history));
  });

  it.each([false,true])("shows the real support address in all three places with history=%s",history=>{
    const text=paragraphs(publishedLegalDocuments(history));
    expect(text).toContain(`If you can't open the app, email ${SUPPORT_EMAIL} from the address on your account and we will delete it within 30 days.`);
    expect(text).toContain(`Questions about privacy: ${SUPPORT_EMAIL}.`);
    expect(text).toContain(`We may update these terms and will change the date above when we do. Questions: ${SUPPORT_EMAIL}.`);
    expect(text.filter(t=>t.includes(SUPPORT_EMAIL))).toHaveLength(3);
    expect(text.join("\n")).not.toContain("{supportEmail}");
  });

  it("describes no membership: no prices, trial or monthly caps",()=>{
    for(const history of [false,true]){
      const text=paragraphs(publishedLegalDocuments(history)).join("\n");
      expect(text).not.toMatch(/\$9\.99|\$59\.99|membership|trial|researched wishes a month|Stripe|free plan/i);
      expect(text).toContain("Dandelist is free to use");
    }
  });

  it("is excluded from the cleaning manifest with the explicit status PUBLISHED",()=>{
    const root=fileURLToPath(new URL("../../../",import.meta.url));
    const core=createRequire(import.meta.url)("../../../scripts/copy-clean/core.mjs");
    expect(published.PUBLISHED_LEGAL_COPY_STATUS).toBe("PUBLISHED");
    expect(core.PUBLISHED).toEqual({"apps/mobile/lib/legal-published.ts":"PUBLISHED_LEGAL_COPY_STATUS"});
    expect(core.SOURCES).not.toContain("apps/mobile/lib/legal-published.ts");
    expect(core.published(root)).toEqual([expect.objectContaining({source:"apps/mobile/lib/legal-published.ts",status:"PUBLISHED"})]);
    expect(core.manifest(root).filter((item:{source:string})=>item.source.endsWith("legal-published.ts"))).toEqual([]);
    // The membership text keeps its cleaned receipts.
    expect(core.verify(root).status).toBe("CLEANED");
  });
});

describe("which text the legal pages show",()=>{
  it.each([false,true])("shows the published text unless membership is exactly on, with history=%s",history=>{
    for(const membership of [undefined,false,"true" as unknown as boolean,1 as unknown as boolean]){
      expect(legalDocuments(history,membership)).toEqual(publishedLegalDocuments(history));
    }
    expect(legalDocuments(history)).toEqual(publishedLegalDocuments(history));
  });

  it.each([false,true])("shows the membership text, with its cleaned wording, when membership is on, with history=%s",history=>{
    const [privacy,terms]=legalDocuments(history,true);
    expect(privacy?.sections.slice(0,PRIVACY.length)).toEqual(PRIVACY);expect(terms?.sections.slice(0,TERMS.length)).toEqual(TERMS);
    const text=paragraphs(legalDocuments(history,true));
    expect(text.join("\n")).toContain("Membership is billed monthly through Apple or Google.");
    expect(text.join("\n")).not.toContain("$9.99");
    expect(text.filter(t=>t.includes(SUPPORT_EMAIL))).toHaveLength(3);
    expect(text.join("\n")).not.toContain("{supportEmail}");
  });
});
