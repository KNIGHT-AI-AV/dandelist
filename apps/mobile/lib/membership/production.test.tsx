import { createElement } from "react";
import { act,create } from "react-test-renderer";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { afterEach,expect,it,vi } from "vitest";
import copy from "./copy.json";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
afterEach(()=>vi.unstubAllGlobals());
it("preview returns nothing outside __DEV__ before importing fixture code",async()=>{
  const source=readFileSync(new URL("../../app/dev/membership-preview.tsx",import.meta.url),"utf8");
  expect(source).toContain("if(!__DEV__)return null;");
  vi.stubGlobal("__DEV__",false);
  const {default:Preview}=await import("../../app/dev/membership-preview");
  let root!:ReturnType<typeof create>;await act(async()=>{root=create(createElement(Preview));});expect(root.toJSON()).toBeNull();await act(async()=>root.unmount());
});
it("production Metro excludes both the fixture route and its module from the route context",()=>{
  const config=readFileSync(new URL("../../metro.config.js",import.meta.url),"utf8");
  const read=(env:string)=>{const module={exports:{} as {resolver:{blockList:RegExp[]}}};const require=Object.assign(()=>({getDefaultConfig:()=>({resolver:{blockList:[]},transformer:{assetPlugins:[]}})}),{resolve:()=>"local-plugin"});new Function("require","module","__dirname","process",config)(require,module,"synthetic",{env:{NODE_ENV:env}});return module.exports;};
  const prod=read("production"),dev=read("development");
  for(const file of ["Z:/app/dev/membership-preview.tsx","Z:/components/membership/preview.tsx"]){expect(prod.resolver.blockList.some(r=>r.test(file))).toBe(true);expect(dev.resolver.blockList.some(r=>r.test(file))).toBe(false);}
});
it("cross-drive asset URLs are portable while source files remain unchanged",()=>{
  const require=createRequire(import.meta.url),normalize=require("../../scripts/metro-asset-path.cjs");
  const asset={httpServerLocation:"/assets/C:/fixture/node_modules/expo-router/assets",files:["C:/fixture/icon.png"],hash:"synthetic"};
  expect(normalize(asset)).toEqual({...asset,httpServerLocation:"/assets/vendor/expo-router/assets"});
  const local={...asset,httpServerLocation:"/assets/assets"};expect(normalize(local)).toBe(local);
});
it("all membership copy is explicitly UNCLEANED, fixed and free of unsupported claims or urgency",()=>{
  expect(copy.status).toBe("UNCLEANED");
  for(const [key,text] of Object.entries(copy)){expect(typeof text).toBe("string");if(key!=="status")expect(text).not.toMatch(/!|unlimited|live web|image generation|voice|limited time|popular|countdown/i);}
});
