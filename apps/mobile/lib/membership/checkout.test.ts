import { afterEach,expect,it,vi } from "vitest";
import { pollMembership,webBilling,redirectBilling } from "./checkout";
import { actionKey } from "./words";
import type { Membership } from "./state";
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it("billing navigation stays in the same tab so the pending intent survives",()=>{const assign=vi.fn(),open=vi.fn();vi.stubGlobal("window",{location:{assign},open});redirectBilling("https://checkout.stripe.com/c/test");expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/test");expect(open).not.toHaveBeenCalled();});
it("fresh keys belong to actions, including a retry; checkout and trial use the server contracts",async()=>{
  const api=vi.fn(async()=>Response.json({url:"https://checkout.stripe.com/c/test"}));const service=webBilling(api);
  expect(await service.checkout("yearly")).toEqual({kind:"unavailable"});
  await service.checkout("monthly");await service.checkout("monthly");
  const calls=api.mock.calls as unknown as [string,RequestInit][];
  expect(calls.map(([p,i])=>[p,JSON.parse(String(i.body))])).toEqual([["/me/billing/checkout",{plan:"monthly"}],["/me/billing/checkout",{plan:"monthly"}]]);
  expect(new Set(calls.map(([,i])=>(i.headers as Record<string,string>)["Idempotency-Key"])).size).toBe(2);
  api.mockResolvedValueOnce(Response.json({access:{}}));expect(await service.trial()).toEqual({kind:"trial"});
  expect(JSON.parse(String((api.mock.calls as unknown as [string,RequestInit][]).at(-1)![1].body))).toEqual({platform:"web"});
  expect(actionKey()).not.toBe(actionKey());
});
it.each([[409,"already_member"],[409,"billing_busy"],[503,"ai_unavailable"],[409,"duplicate"]] as const)("billing %s %s is a structured state, never an error toast",async(status,code)=>{
  const result=await webBilling(async()=>Response.json({code,platform:"ios"},{status})).checkout("monthly");expect(result.kind).toBe(code==="duplicate"?"billing_busy":code);
});
it.each(["http://checkout.stripe.com/a","https://evil.invalid/a","https://checkout.stripe.com.evil.invalid/a","https://user@checkout.stripe.com/a"])("billing refuses an untrusted redirect %s",async url=>{expect(await webBilling(async()=>Response.json({url})).checkout("monthly")).toEqual({kind:"unavailable"});});
it("portal uses an empty body and the verified server portal host",async()=>{const api=vi.fn(async()=>Response.json({url:"https://billing.stripe.com/p/session/test"}));expect((await webBilling(api).portal()).kind).toBe("redirect");expect(api).toHaveBeenCalledWith("/me/billing/portal",expect.objectContaining({method:"POST",body:"{}"}));});
it("return waits for a fresh member response, not free, trial, an error or a redirect",async()=>{
  vi.useFakeTimers();const refresh=vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({tier:"free"}).mockResolvedValueOnce({tier:"trial"}).mockResolvedValueOnce({tier:"member"}),states:string[]=[];
  const promise=pollMembership(refresh,new AbortController().signal,s=>states.push(s));await vi.advanceTimersByTimeAsync(4500);await promise;
  expect(states).toEqual(["waiting","confirmed"]);expect(refresh).toHaveBeenCalledTimes(4);
});
it("return times out calmly, and a new check can confirm later",async()=>{
  vi.useFakeTimers();const refresh=vi.fn(async()=>({tier:"free"} as Membership)),states:string[]=[];
  const p=pollMembership(refresh,new AbortController().signal,s=>states.push(s));await vi.advanceTimersByTimeAsync(60000);await p;expect(states).toEqual(["waiting","timeout"]);
  refresh.mockResolvedValueOnce({tier:"member"} as Membership);await pollMembership(refresh,new AbortController().signal,s=>states.push(s));expect(states.at(-1)).toBe("confirmed");
});
it("return stops on unmount or owner change",async()=>{vi.useFakeTimers();const abort=new AbortController(),refresh=vi.fn(async()=>null),states:string[]=[];const p=pollMembership(refresh,abort.signal,s=>states.push(s));await vi.advanceTimersByTimeAsync(1500);abort.abort();await p;await vi.advanceTimersByTimeAsync(60000);expect(refresh).toHaveBeenCalledTimes(2);expect(states).toEqual(["waiting"]);});
