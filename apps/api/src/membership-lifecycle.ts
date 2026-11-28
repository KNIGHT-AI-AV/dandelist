import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";
import type { Db } from "./db";

interface Admission { userId: string; request: string; token: string; owned: boolean }
interface RequestWork { db: Db; admission?: Admission; pending: number; closed: boolean }
const work = new AsyncLocalStorage<RequestWork>();

/** Only this request's admission can be released; SQL fences stale owners and started work. */
async function release(state: RequestWork): Promise<void> {
  const a = state.admission;
  if (!state.closed || state.pending || !a?.owned) return;
  try { await state.db.query("select entitlement_release($1,$2,$3)", [a.userId, a.request, a.token]); }
  catch { console.warn("membership release deferred to lease expiry"); }
}

/** Flag off creates no context and performs no membership queries. */
export function membershipLifecycle(deps: { db: Db; entitlementsEnabled?: boolean }): MiddlewareHandler {
  return async (_c, next) => {
    if (!deps.entitlementsEnabled) return next();
    const state: RequestWork = { db: deps.db, pending: 0, closed: false };
    return work.run(state, async () => {
      try { await next(); }
      finally { state.closed = true; await release(state); }
    });
  };
}

export function bindMembershipAdmission(db: Db, admission: Admission): void {
  const state = work.getStore();
  if (!state || state.db !== db || state.admission) throw new Error("Missing membership request scope");
  state.admission = admission;
}

/** A refused duplicate pick claim must not release the request that is still making the pick. */
export function ownMembershipAdmission(): void {
  const admission = work.getStore()?.admission;
  if (admission) admission.owned = true;
}

/** Background hunts and SSE turns own their pending admission until their actual work ends. */
export function retainMembershipWork<T>(promise: Promise<T>): Promise<T> {
  const state = work.getStore();
  if (!state) return promise;
  state.pending++;
  return promise.finally(async () => { state.pending--; await release(state); });
}

/** Added to the existing user policy, never supplied by HTTP. Start and reserve commit together. */
export function membershipReservation(db: Db, userId?: string): { admissionRequest: string; admissionToken: string } | undefined {
  const state = work.getStore(), a = state?.admission;
  if (state?.db !== db || !a || a.userId !== userId) return;
  return { admissionRequest: a.request, admissionToken: a.token };
}
