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
  // Compare the Photo export itself: other primitives in lux.tsx may change (QuietButton gained `disabled` in 0eae17e).
  const photo=(source:string)=>{const text=source.replace(/\r\n/g,"\n");const start=text.indexOf("export function Photo(");const end=text.indexOf("\nexport ",start+1);expect(start).toBeGreaterThan(-1);return text.slice(start,end<0?undefined:end);};
  expect(photo(readFileSync(new URL("../../components/lux.tsx",import.meta.url),"utf8"))).toBe(photo(execFileSync("git",["show","bd39978:apps/mobile/components/lux.tsx"],{encoding:"utf8"})));
});
