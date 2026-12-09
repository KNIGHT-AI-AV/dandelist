import { expect,it } from "vitest";
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import type { Wish } from "../wishes";
import { mostWantedPhoto } from "./photos";
it("V1 and V2 choose the most-wanted photographed wish in the person's own order",()=>{
  const wish=(tier:Wish["tier"],imageUrl?:string)=>({tier,details:{agent:{imageUrl}}} as Wish);
  expect(mostWantedPhoto([wish("dream","someday"),wish("nice","nice"),wish("must","first"),wish("must","second")])).toBe("first");
  expect(mostWantedPhoto([wish("must"),wish("nice","nice")])).toBe("nice");expect(mostWantedPhoto([])).toBeUndefined();
});
it("R3-3 the shared Photo primitive is byte-identical to bd39978",()=>{
  // The Photo function itself, not the whole kit file: the kit's buttons gained press feedback on 2026-12-09.
  const photo=(source:string)=>{const start=source.indexOf("export function Photo(");const end=source.indexOf("\nexport function ",start+1);expect(start).toBeGreaterThan(-1);return source.slice(start,end);};
  expect(photo(readFileSync(new URL("../../components/lux.tsx",import.meta.url),"utf8"))).toBe(photo(execFileSync("git",["show","bd39978:apps/mobile/components/lux.tsx"],{encoding:"utf8"})));
});
