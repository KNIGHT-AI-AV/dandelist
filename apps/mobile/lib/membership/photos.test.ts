import { afterEach,expect,it,vi } from "vitest";
import type { Wish } from "../wishes";
import { cachedPhoto,mostWantedPhoto,rememberLoadedPhoto } from "./photos";
afterEach(()=>vi.unstubAllGlobals());
it("V1 and V2 choose the most-wanted photographed wish in the person's own order",()=>{
  const wish=(tier:Wish["tier"],imageUrl?:string)=>({tier,details:{agent:{imageUrl}}} as Wish);
  expect(mostWantedPhoto([wish("dream","someday"),wish("nice","nice"),wish("must","first"),wish("must","second")])).toBe("first");
  expect(mostWantedPhoto([wish("must"),wish("nice","nice")])).toBe("nice");expect(mostWantedPhoto([])).toBeUndefined();
});
it("V1 only copies already decoded images and makes no network request",()=>{
  const fetch=vi.fn(),drawImage=vi.fn(),toDataURL=vi.fn(()=>"data:image/jpeg;base64,cached");vi.stubGlobal("fetch",fetch);
  vi.stubGlobal("document",{images:[{src:"cached-pick",complete:true,naturalWidth:200}],createElement:()=>({getContext:()=>({drawImage}),toDataURL})});
  rememberLoadedPhoto("cached-pick");expect(cachedPhoto("cached-pick")).toBe("data:image/jpeg;base64,cached");expect(cachedPhoto("not-loaded")).toBeUndefined();expect(drawImage).toHaveBeenCalledTimes(1);expect(fetch).not.toHaveBeenCalled();
});
