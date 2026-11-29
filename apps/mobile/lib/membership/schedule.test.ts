import { expect,it } from "vitest";
import { MembershipSchedule,type Suppression } from "./schedule";
const context={signedIn:true,consented:true,route:"/wishes"};
it.each(["hunt","typing","reveal","welcome","concierge","purchase","restore"] as Suppression[])("G3 suppresses %s until completion",kind=>{
  let now=10000;const s=new MembershipSchedule(()=>now);const done=s.begin(kind);
  expect(s.canPresent(context)).toBe(false);now+=30000;expect(s.canPresent(context)).toBe(false);done();
  if(kind==="hunt"||kind==="reveal"){now+=1999;expect(s.canPresent(context)).toBe(false);now+=1;}
  expect(s.canPresent(context)).toBe(true);done();expect(s.canPresent(context)).toBe(true);
});
it("G3 overlapping hunts cannot release each other's suppression",()=>{
  let now=10000;const s=new MembershipSchedule(()=>now),a=s.begin("hunt"),b=s.begin("hunt");a();now+=2000;
  expect(s.canPresent(context)).toBe(false);b();now+=2000;expect(s.canPresent(context)).toBe(true);
});
it("G3 reveal settles again after a hunt result lands",()=>{
  let now=10000;const s=new MembershipSchedule(()=>now),hunt=s.begin("hunt");hunt();now+=2000;
  const reveal=s.begin("reveal");now+=1000;reveal();now+=1999;expect(s.canPresent(context)).toBe(false);now++;expect(s.canPresent(context)).toBe(true);
});
it.each(["legal","terms","privacy","export","delete","sign-out","signout","help","report"])("G1 never sells on %s",route=>{
  expect(new MembershipSchedule().canPresent({...context,route:`/settings/${route}?from=home`})).toBe(false);
});
it("G1 requires sign-in and consent",()=>{
  const s=new MembershipSchedule();expect(s.canPresent({...context,signedIn:false})).toBe(false);expect(s.canPresent({...context,consented:false})).toBe(false);
});
it("G1 suppresses protected overlays whose underlying route stays on home",()=>{
  expect(new MembershipSchedule().canPresent({...context,protectedScreen:true})).toBe(false);
});
it("local gate cannot invent server IDs or reuse stale eligibility",()=>{
  let now=10000;const s=new MembershipSchedule(()=>now);expect(s.surfaces([],now,context)).toEqual([]);
  expect(s.surfaces(["S1"],now,context)).toEqual(["S1"]);now+=30000;expect(s.surfaces(["S1"],10000,context)).toEqual([]);
  expect(s.surfaces(["S1"],now+1,context)).toEqual([]);
});
