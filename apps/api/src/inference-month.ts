import type { Db } from "./db";

/** Numeric diagnostics only. The database claims a month once across restarts/instances. */
export async function reportInferenceMonth(db:Db,now:Date,ceiling?:number):Promise<void>{
  if(ceiling===undefined)return;
  try{
    const value=(await db.query<{value:Record<string,number>|null}>("select inference_month_warning($1,$2) as value",[now.toISOString(),ceiling])).rows[0]?.value;
    if(value)console.warn(JSON.stringify({event:"inference_month_80pct",...value}));
  }catch{/* Diagnostics must not affect admission, settlement or responses. */}
}
export async function inferenceMonthStatus(db:Db,now:Date,ceiling?:number){
  const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1));
  const spent=Number((await db.query<{usd:string}>("select coalesce(sum(cost_usd),0) as usd from spend_ledger where model like 'claude-%' and created_at >= $1 and created_at < $2",[start.toISOString(),end.toISOString()])).rows[0]?.usd??0);
  return {monthStart:start.toISOString(),spendUsd:spent,ceilingUsd:ceiling??null,percent:ceiling===undefined?null:spent/ceiling*100};
}
