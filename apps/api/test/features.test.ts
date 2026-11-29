import { expect,it,vi } from "vitest";
import { createApp } from "../src/app";
import type { Db } from "../src/db";

const fixture=(deps:{modelHistory?:boolean;entitlementsEnabled?:boolean})=>{
  const query=vi.fn(async()=>{throw new Error("No DB access expected");});
  const exec=vi.fn(async()=>{throw new Error("No DB access expected");});
  const sendCode=vi.fn(async()=>{throw new Error("No email expected");});
  const app=createApp({db:{query,exec} as Db,mailer:{sendCode},jwtSecret:"fixture-secret-over-32-characters-long",codePepper:"fixture-pepper-over-16",now:()=>new Date(),webOrigins:["https://web.fixture.invalid"],...deps});
  return {app,query,exec,sendCode};
};

it.each([undefined,false,true])("public feature read reports history=%s without account/database work",async modelHistory=>{
  const {app,query,exec,sendCode}=fixture({modelHistory});
  const response=await app.request("/config/features",{headers:{Origin:"https://web.fixture.invalid"}});
  expect(response.status).toBe(200);expect(await response.json()).toEqual({chatContinuity:modelHistory===true,voiceWishes:false,generatedImages:false,webSearch:false});
  expect(response.headers.get("cache-control")).toBe("public, max-age=60");expect(response.headers.get("access-control-allow-origin")).toBe("https://web.fixture.invalid");
  expect(response.headers.get("set-cookie")).toBe(null);expect(query).not.toHaveBeenCalled();expect(exec).not.toHaveBeenCalled();expect(sendCode).not.toHaveBeenCalled();
});

it.each([
  [undefined,undefined],[false,undefined],[true,true],
])("membership is true exactly when ENTITLEMENTS_ENABLED is on (entitlements=%s), and absent otherwise",async(entitlementsEnabled,membership)=>{
  for(const modelHistory of [false,true]){
    const {app,query,exec,sendCode}=fixture({modelHistory,entitlementsEnabled});
    const response=await app.request("/config/features",{headers:{Origin:"https://web.fixture.invalid"}});
    const body=await response.json() as Record<string,unknown>;
    expect(response.status).toBe(200);
    expect(body).toEqual({chatContinuity:modelHistory,voiceWishes:false,generatedImages:false,webSearch:false,...(membership?{membership:true}:{})});
    // Off keeps the archived flag-off body exactly: no membership key at all, so nothing can read it as on.
    expect("membership" in body).toBe(membership===true);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");expect(response.headers.get("set-cookie")).toBe(null);
    expect(query).not.toHaveBeenCalled();expect(exec).not.toHaveBeenCalled();expect(sendCode).not.toHaveBeenCalled();
  }
});
