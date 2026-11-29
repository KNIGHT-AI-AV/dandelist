import { createElement } from "react";
import { act,create } from "react-test-renderer";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { fileURLToPath } from "node:url";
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
it.each(["development","production"])("R2 default Metro config is stock plus only production exclusions in %s",env=>{
  const resolveRequest=vi.fn(),stock={resolver:{blockList:[/existing/],resolveRequest,sourceExts:["tsx"]},transformer:{assetPlugins:["stock-plugin"]},watchFolders:["stock-watch"]};
  const expected={...stock,resolver:{...stock.resolver,blockList:[...stock.resolver.blockList,...(env==="production"?[/[/\\]app[/\\]dev[/\\]/,/[/\\]components[/\\]membership[/\\]preview\.tsx$/]:[])]}};
  for(const flag of [undefined,"0","true"]){
    const module={exports:{}},resolve=vi.fn(()=>"local-adapter"),require=Object.assign(()=>({getDefaultConfig:()=>({...stock,resolver:{...stock.resolver},transformer:{...stock.transformer}})}),{resolve});
    new Function("require","module","__dirname","process",readFileSync(new URL("../../metro.config.js",import.meta.url),"utf8"))(require,module,"synthetic",{env:{NODE_ENV:env,DANDELIST_LOCAL_JUNCTIONS:flag}});
    expect(module.exports).toEqual(expected);expect(resolve).not.toHaveBeenCalled();
  }
});
it("R2 junction adapters require explicit opt-in and only replace the web router context",()=>{
  const fallback=vi.fn(()=>"stock-resolution"),stock={resolver:{resolveRequest:fallback},transformer:{assetPlugins:["stock-plugin"]}};
  const module={exports:{} as typeof stock},require=Object.assign(()=>({getDefaultConfig:()=>stock}),{resolve:(file:string)=>file});
  new Function("require","module","__dirname","process",readFileSync(new URL("../../metro.config.js",import.meta.url),"utf8"))(require,module,"synthetic",{env:{DANDELIST_LOCAL_JUNCTIONS:"1"}});
  expect(module.exports.transformer.assetPlugins).toEqual(["stock-plugin","./scripts/metro-asset-path.cjs"]);
  const resolve=module.exports.resolver.resolveRequest as unknown as (context:object,name:string,platform:string)=>unknown;
  expect(resolve({},"expo-router/_ctx","web")).toEqual({type:"sourceFile",filePath:"./router-context.js"});
  expect(resolve({},"expo-router/_ctx","ios")).toBe("stock-resolution");expect(resolve({},"other","web")).toBe("stock-resolution");
  expect(readFileSync(new URL("../../scripts/membership-preview.cjs",import.meta.url),"utf8")).toContain("DANDELIST_LOCAL_JUNCTIONS:'1'");
});
it("all membership copy has matching receipts or stays UNCLEANED before Part B, without unsupported claims or urgency",()=>{
  const {verify}=createRequire(import.meta.url)("../../../../scripts/copy-clean/core.mjs");
  const result=verify(fileURLToPath(new URL("../../../../",import.meta.url)));
  expect(copy.status).toBe(result.status);
  for(const [key,text] of Object.entries(copy)){expect(typeof text).toBe("string");if(key!=="status")expect(text).not.toMatch(/!|unlimited|live web|image generation|voice|limited time|popular|countdown/i);}
});

it("V6 production copy-cleaning input excludes all preview keys and labels",()=>{
  expect(Object.keys(copy).filter(k=>k.startsWith("preview"))).toEqual([]);
  const source=readFileSync(new URL("../../components/membership/preview.tsx",import.meta.url),"utf8");
  expect(source).toContain("export const previewCopy=");expect(source).toContain('"previewTitle": "Membership preview"');
});
it("V7 preview trial-ended and lapsed fixtures explicitly deny another trial",()=>{
  const source=readFileSync(new URL("../../components/membership/preview.tsx",import.meta.url),"utf8");
  expect(source).toContain('trialEligible:surface!=="S12"&&surface!=="S13"');
});

it("production copy and development labels are strict UTF-8",()=>{
  for(const path of ["./copy.json","../../components/membership/preview.tsx"]){
    const bytes=readFileSync(new URL(path,import.meta.url));expect(()=>new TextDecoder("utf-8",{fatal:true}).decode(bytes)).not.toThrow();
    expect(new TextDecoder().decode(bytes).startsWith("\u00ef\u00bb\u00bf")).toBe(false);
  }
  expect(copy.trialDays).toBe("Trial \u00b7 {days} days left");expect(copy.planLine.endsWith("\u203a")).toBe(true);
});
