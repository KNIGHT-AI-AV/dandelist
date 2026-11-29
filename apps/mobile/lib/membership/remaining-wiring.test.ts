import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { expect,it } from "vitest";
import { dreamTurn } from "../dream";
import { reminderWords,copy } from "./words";
const source=(path:string)=>readFileSync(new URL(`../../${path}`,import.meta.url),"utf8");
it("MG181 S5 occupies normal document flow below a finished price, never the price overlay",()=>{
  const add=source("app/wishes/new.tsx"),detail=source("app/wishes/[id].tsx");
  expect(add).toMatch(/<Statement[^]*?<\/Rise>\s*\{!revealing&&run\?\.status==="done"\?<AfterSuccessCard/);
  expect(detail).toMatch(/<Statement[^]*?<\/Animated.View>[^]*?settled&&a\?\.runId&&!worth\?<AfterSuccessCard/);
});
it("MG181 placements connect S3 above Start, S6 retake and concierge, and S10 to the empty pick slot",()=>{
  expect(source("app/wishes/new.tsx")).toMatch(/<KeyboardDock onHeight=\{setAskDock\}>\s*<LastResearchNote\/>\s*<PrimaryButton/);
  expect(source("components/detail/retake.tsx")).toContain('<MemberMark kind="retake"/>');
  expect(source("components/home/chat-page.tsx")).toContain('<MemberMark kind="concierge"/>');
  expect(source("components/list/today-cards.tsx")).toContain('s.checked&&!s.visible&&s.pick?.day!==s.day?<PickTeaser day={s.day}/>');
});
it("MG181 first-hunt adoption owns a welcome/hunt task and refreshes after a kept priced wish",()=>{
  const list=source("components/home/list-page.tsx");expect(list).toContain('membership.begin("welcome")');expect(list).toContain('membership.begin("hunt")');expect(list).toContain('priced:membership.refresh');expect(list).toContain('.finally(release)');
});
it("MG181 concierge preserves structured limit errors and supplies a fresh admitted request key",async()=>{
  let headers:HeadersInit|undefined;
  await expect(dreamTurn(async(_path,init)=>{headers=init?.headers;return Response.json({error:"Synthetic limit",code:"allowance_concierge",resetAt:"2026-12-01T00:00:00Z"},{status:429});},null,{type:"message",text:"Synthetic"},()=>{},{requestKey:"membership_synthetic"})).rejects.toMatchObject({status:429,code:"allowance_concierge",resetAt:"2026-12-01T00:00:00Z"});
  expect(new Headers(headers).get("Idempotency-Key")).toBe("membership_synthetic");
});
it("MG181 flag-off concierge sends no new admission header",async()=>{let headers:HeadersInit|undefined;await expect(dreamTurn(async(_path,init)=>{headers=init?.headers;return new Response(null,{status:500});},null,{type:"message",text:"Synthetic"},()=>{})).rejects.toThrow();expect(new Headers(headers).has("Idempotency-Key")).toBe(false);});
it("MG181 reminder integration passes membership authority and checks the owner before replacing notifications",()=>{const text=source("components/home/reminders.tsx");expect(text).toContain("membership:live.current.membership");expect(text.indexOf("currentSignIn()!==atSession")).toBeLessThan(text.indexOf("await notifier.replace(plan)"));});
it("MG181 free notification permission copy never promises a daily pick; unknown membership keeps legacy copy",()=>{const m={tier:"free"} as Parameters<typeof reminderWords>[0];expect(reminderWords(m)).toEqual({title:copy.pickReminderFreeTitle,body:copy.pickReminderFreeBody});expect(reminderWords(m).body).not.toContain("each morning");expect(reminderWords(null)).toEqual({title:copy.pickReminderDailyTitle,body:copy.pickReminderDailyBody});expect(source("components/list/today-cards.tsx")).toContain("reminderWords(useMembershipUI().value)");});
