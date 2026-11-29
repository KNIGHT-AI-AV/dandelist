export type SurfaceId = `S${1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16|17}`;
export type Suppression = "hunt"|"typing"|"reveal"|"welcome"|"concierge"|"purchase"|"restore";
export interface PresentationContext { signedIn: boolean; consented: boolean; route: string; protectedScreen?: boolean }

/** Local G1/G3 gate only. Server eligibility and a successful event claim are also required by the future UI. */
export class MembershipSchedule {
  private active = new Set<symbol>();
  private settledAt = 0;
  constructor(private clock:()=>number=Date.now) {}

  /** End a hunt only when its result lands. Independent tokens preserve overlapping tasks. */
  begin(kind: Suppression): ()=>void {
    const token=Symbol(kind);this.active.add(token);
    return ()=>{
      if(!this.active.delete(token))return;
      if(kind==="hunt" || kind==="reveal")this.settledAt=Math.max(this.settledAt,this.clock()+2000);
    };
  }

  canPresent(context: PresentationContext): boolean {
    const now=this.clock();
    if(!context.signedIn || !context.consented || context.protectedScreen || !Number.isFinite(now))return false;
    const route=context.route.split(/[?#]/)[0]??"";
    if(/(?:^|\/)(?:legal|terms|privacy|export|delete|sign-out|signout|help|report)(?:\/|$)/.test(route))return false;
    return this.active.size===0 && now>=this.settledAt;
  }

  surfaces(ids: readonly SurfaceId[], checkedAt: number, context: PresentationContext): readonly SurfaceId[] {
    const age=this.clock()-checkedAt;
    return this.canPresent(context) && age>=0 && age<30000 ? ids : [];
  }
}
