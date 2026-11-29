import { createElement } from "react";
import { act,create,type ReactTestRenderer } from "react-test-renderer";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { MembershipSchedule } from "../../lib/membership/schedule";
import type { Wish } from "../../lib/wishes";
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const h=vi.hoisted(()=>({begin:vi.fn(),money:vi.fn(),land:[] as ((r:{finished:boolean})=>void)[],stop:vi.fn()}));
vi.mock("react-native",()=>({Platform:{OS:"web"},View:"View",Text:"Text",Pressable:"Pressable",PanResponder:{create:()=>({panHandlers:{}})},Animated:{View:"AnimatedView",Text:"AnimatedText",Value:class{setValue(){}interpolate(){return 0;}},add:()=>0,multiply:()=>0,divide:()=>0,spring:()=>({start(){}}),timing:()=>({start:(cb:(r:{finished:boolean})=>void)=>h.land.push(cb),stop:()=>h.stop()})}}));
vi.mock("@dandelist/cost",()=>({recurringBreakdown:()=>({perMonth:0})}));
vi.mock("../../lib/currency",()=>({useMoney:()=>{h.money();return {symbol:"$",format:()=>"100"};}}));
vi.mock("../../lib/motion",()=>({ease:{out:{}},spring:{snap:{},settle:{}},native:false,haptic:{select(){}},useReducedMotion:()=>false,usePress:()=>({scale:1})}));
vi.mock("../../lib/theme",async()=>{const p=await import("../../lib/palette");return {...p,usePalette:()=>p.THEMES.ivory.palette};});
import { MembershipContext,MembershipTaskContext,type UI } from "../../lib/membership/ui";
vi.mock("../../lib/worth",()=>({isPriceless:()=>false,priceWords:()=>"Synthetic price"}));
vi.mock("../../lib/photo-credit",()=>({isSimilarPhoto:()=>false}));
vi.mock("../lux",()=>({Money:"Money",Photo:"Photo",Shade:"Shade"}));
vi.mock("../list/card-line",()=>({CardLine:"CardLine"}));
vi.mock("../worth",()=>({savedGlyph:()=>""}));
vi.mock("./pager",()=>({usePageSwipe:()=>null}));
const {GrowingCards}=await import("./growing-cards");
let clock=1000,schedule:MembershipSchedule,root:ReactTestRenderer|null=null;
const context={signedIn:true,consented:true,route:"/wishes"};
const wish=(id:string):Wish=>({id,name:"Synthetic priced wish",kind:"buy",tier:"nice",details:{},item:{id,upfrontCents:100,recurring:[]},createdAt:"2026-11-28T20:00:00Z"});
const cards=(ids:string[])=>createElement(GrowingCards,{wishes:ids.map(wish),g:{rest:200,grow:100,gap:4},scrollY:{interpolate:()=>0} as never,listTop:0,focus:0,width:390,onOpen(){},onQuick(){},onRemove(){}});
const taskApi={begin:h.begin,protect:()=>()=>{},key:()=>undefined};
const node=(ids:string[])=>createElement(MembershipTaskContext.Provider,{value:taskApi},cards(ids));
beforeEach(()=>{clock=1000;schedule=new MembershipSchedule(()=>clock);h.land=[];vi.clearAllMocks();h.begin.mockImplementation(kind=>schedule.begin(kind));});
afterEach(async()=>{await act(async()=>root?.unmount());root=null;});
it("MG181 an initial kept price settles for two seconds after its list card lands",async()=>{await act(async()=>{root=create(node(["a"]));});expect(schedule.canPresent(context)).toBe(false);clock=2999;expect(schedule.canPresent(context)).toBe(false);clock=3000;expect(schedule.canPresent(context)).toBe(true);});
it("MG181 a new kept price waits for its real fade completion, then two more seconds",async()=>{await act(async()=>{root=create(node(["a"]));});clock=3000;await act(async()=>root!.update(node(["a","b"])));clock=7000;expect(schedule.canPresent(context)).toBe(false);await act(async()=>h.land[0]!({finished:true}));clock=8999;expect(schedule.canPresent(context)).toBe(false);clock=9000;expect(schedule.canPresent(context)).toBe(true);});
it("MG181 an interrupted card reveal releases its task without skipping the settle",async()=>{await act(async()=>{root=create(node(["a"]));});clock=3000;await act(async()=>root!.update(node(["a","b"])));clock=5000;await act(async()=>root!.unmount());root=null;expect(h.stop).toHaveBeenCalledOnce();clock=6999;expect(schedule.canPresent(context)).toBe(false);clock=7000;expect(schedule.canPresent(context)).toBe(true);});

it("R2-3 a real list Card only using begin renders once across membership refresh",async()=>{
  const child=cards(["a"]),wrapper=(value:UI)=>createElement(MembershipTaskContext.Provider,{value:taskApi},createElement(MembershipContext.Provider,{value},child));
  await act(async()=>{root=create(wrapper({value:null} as UI));});const count=h.money.mock.calls.length;expect(count).toBe(2); // Card and its accessible label each read useMoney once.
  await act(async()=>root!.update(wrapper({value:{tier:"free"},checkedAt:Date.now()} as UI)));expect(h.money).toHaveBeenCalledTimes(count);
});
