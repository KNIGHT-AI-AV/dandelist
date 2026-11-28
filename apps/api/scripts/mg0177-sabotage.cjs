/* Offline mutation checks. Never install dependencies or contact a provider.
 * Run from this worktree: node apps/api/scripts/mg0177-sabotage.cjs <log-directory> [plant-regex|--resume]
 * Each plant starts with its own green targeted baseline and is restored byte-for-byte.
 */
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../../..'),logs=path.resolve(process.argv[2]||'');
if(!process.argv[2])throw Error('Pass a log directory');
fs.mkdirSync(logs,{recursive:true});
const plants=[];
function plant(name,file,from,to,test='free-tier',selector){plants.push({name,file:'apps/api/'+file,from,to,test,selector});}
const sql='sql/035_free_tier.sql';
const capRows={free:[3,10,1,0],trial:[10,60,1,5],member:[20,200,1,15]};
for(const [tier,caps] of Object.entries(capRows))for(const [i,kind] of ['hunt','concierge','pick','retake'].entries()){
  const row=`when '${tier}' then case p_kind when 'hunt' then ${caps[0]} when 'concierge' then ${caps[1]} when 'pick' then ${caps[2]} when 'retake' then ${caps[3]} end`;
  plant(`cap-${tier}-${kind}`,sql,row,row.replace(`when '${kind}' then ${caps[i]}`,`when '${kind}' then ${caps[i]+1}`),'free-tier',`cap ${tier} ${kind}`);
}
plant('ts-cap-mirror','src/entitlements.ts','free:{hunt:3,concierge:10,pick:1,retake:0}','free:{hunt:4,concierge:10,pick:1,retake:0}','free-tier','cap free hunt');
plant('duplicate',sql,"return 'duplicate';","return 'admitted';",'free-tier','duplicate IDs|parallel copies');
plant('fingerprint-conflict',sql,'previous.fingerprint<>p_fingerprint','false','free-tier','duplicate IDs');
plant('kind-conflict',sql,'previous.kind<>p_kind','false','free-tier','duplicate IDs');
plant('free-month',sql,"then 'IYYY-IW' else 'YYYY-MM'","then 'IYYY-IW' else 'YYYY'",'free-tier','UTC monthly rollover for free');
plant('iso-week',sql,"then 'IYYY-IW' else 'YYYY-MM'","then 'YYYY-MM' else 'YYYY-MM'",'free-tier','ISO Monday');
plant('member-month',sql,"else to_char(p_at at time zone 'UTC','YYYY-MM')","else 'member-lifetime'",'free-tier','UTC monthly rollover for member');
plant('trial-period',sql,"then 'trial:' || p_kind","then 'trial:' || p_kind || to_char(p_at at time zone 'UTC','YYYY-MM')",'free-tier','trial allowances');
plant('daily-pick',sql,"and (k<>'pick' or coalesce(tier,'free')='free' or h.admitted_at >= date_trunc('day',at at time zone 'UTC') at time zone 'UTC')",'','free-tier','picks reset daily');
plant('legacy-trial',sql,"or (tier='trial' and k='hunt' and h.period_key='trial')",'','free-tier','trial allowances');
plant('trial-once',sql,"and e.trial_started_at+interval '14 days'>clock_timestamp()",'','free-tier','later store trial');
plant('fallback-free',sql,"then 'member' else 'free' end;","then 'member' else 'member' end;",'free-tier','falls back to free');
plant('staff-source',sql,"source:=entitlement_staff_source(p_user);","source:=null;",'free-tier','staff source');
plant('free-pool-half','src/spend.ts','cap=dailyUsd*0.5','cap=dailyUsd','free-tier','free pool readiness');
plant('pool-pending','sql/036_spend_tier.sql',"and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')\n      and (p->>'type' <> 'user' or user_id =", "and (p->>'type' <> 'free_pool' or false)\n      and (p->>'type' <> 'user' or user_id =",'free-tier','free pool holds are atomic');
plant('pool-settled','sql/036_spend_tier.sql',"and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')\n        and", "and (p->>'type' <> 'free_pool' or false)\n        and",'free-tier','SQL includes settled');
plant('hold-tier','sql/036_spend_tier.sql',"millisecond',reservation_tier)","millisecond',null)",'free-tier','free pool holds are atomic');
plant('ledger-tier','sql/036_spend_tier.sql','select tier into new.tier','select null::text into new.tier','free-tier','preserves the settlement tier');
plant('legacy-spend-classification','sql/036_spend_tier.sql',"and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')\n        and","and (p->>'type' <> 'free_pool' or tier='free')\n        and",'free-tier','legacy unclassified spend');
plant('legacy-hold-classification','sql/036_spend_tier.sql',"and (p->>'type' <> 'free_pool' or coalesce(tier,'free')='free')\n      and","and (p->>'type' <> 'free_pool' or tier='free')\n      and",'free-tier','legacy unclassified hold');
plant('legacy-readiness','src/spend.ts',"coalesce(tier,'free')='free'","tier='free'",'free-tier','legacy unclassified');
plant('pool-error','src/spend-reservations.ts','if(result==="allowance_pool"){','if(false){','free-tier','free pool holds are atomic');
plant('free-dollar','src/inference.ts','PILOT_USER_UTC_DAY_USD = 0.25','PILOT_USER_UTC_DAY_USD = 0.26','free-tier','free account has');
plant('paid-dollar','src/inference.ts','?0.40:PILOT_USER_UTC_DAY_USD','?0.41:PILOT_USER_UTC_DAY_USD','free-tier','trial account has|member account has');
plant('staff-dollar-source','src/inference.ts','return a.source?"staff" as const:a.tier;','return a.tier;','free-tier','staff keeps the selected');
plant('tier-flag-off','src/inference.ts','if(!deps.entitlementsEnabled)return undefined;','','free-tier','flag-off inference');
plant('admission-flag-off','src/membership.ts','if(!deps.entitlementsEnabled)return;','','dream','MG0177 dream');
plant('membership-route-flag','src/app.ts','if (deps.entitlementsEnabled) app.route','if (true) app.route','inference-routes','GET membership');
plant('hunt-wiring','src/agent/routes.ts','await admitMembership(deps,c,"hunt",body.data);','','inference-routes','hunt admission refuses');
plant('retake-wiring','src/agent/routes.ts','await admitMembership(deps,c,"retake",body.data);','','inference-routes','free photo retakes');
plant('concierge-wiring','src/dream/routes.ts','await admitMembership(deps,c,"concierge",body.data);','','inference-routes','concierge admission refuses');
plant('pick-wiring','src/picks.ts','await admitMembership(deps,c,"pick",{utcDay:now.toISOString().slice(0,10)},`pick_${now.toISOString().slice(0,10)}`);','','inference-routes','pick admission refuses');
plant('interpret-wiring','src/agent/routes.ts','await requireResearchLeft(deps,c.get("userId"));','','inference-routes','free photo retakes');
plant('cache-not-counted','src/agent/routes.ts','await validateCachedMembership(deps,c,"hunt",body.data);','await admitMembership(deps,c,"hunt",body.data);','inference-routes','24-hour cached');
plant('cache-conflict','src/membership.ts','if(result==="conflict")throw new MembershipError("conflict");','','inference-routes','24-hour cached');
plant('cache-key-binding','src/membership.ts','const result=await membershipService(deps).cache(c.get("userId"),kind,request,membershipFingerprint(kind,body));','const result="cached" as string;','inference-routes','24-hour cached');
plant('duplicate-no-dispatch','src/membership.ts','if(result==="admitted")return;','if(result==="admitted"||result==="duplicate")return;','inference-routes','duplicate and conflicting route');
plant('pool-wiring','src/inference.ts','if(tier==="free")await assertFreePool(deps.db,','if(false)await assertFreePool(deps.db,','inference-routes','free pool refusal');
plant('suggestion-tier','src/dream/routes.ts','entitlementsEnabled:deps.entitlementsEnabled, modelHistory:','modelHistory:','inference-routes','free pool applies to light');
plant('month-threshold','sql/037_inference_month_warning.sql','p_ceiling * 0.8','p_ceiling * 0.9','free-tier','monthly warning fires');
plant('month-once','sql/037_inference_month_warning.sql','if not found then return null; end if;','if false then return null; end if;','free-tier','monthly warning fires');
plant('month-rollover','sql/037_inference_month_warning.sql',"start_at:=date_trunc('month',p_at", "start_at:=date_trunc('year',p_at",'free-tier','monthly warning fires');
plant('month-claude-only','sql/037_inference_month_warning.sql',"where model like 'claude-%' and created_at>=start_at",'where created_at>=start_at','free-tier','monthly warning fires');
plant('month-normal-hook','src/inference.ts','    await reportInferenceMonth(deps.db,deps.now(),p.limits.monthlyUsd);\n    await opts.onCost','    await opts.onCost','free-tier','unconfirmed=false');
plant('month-unknown-hook','src/inference.ts','        await reportInferenceMonth(deps.db,deps.now(),p.limits.monthlyUsd);','','free-tier','unconfirmed=true');
plant('month-numeric-only','src/inference-month.ts','{event:"inference_month_80pct",...value}','{event:"inference_month_80pct",extra:"synthetic",...value}','free-tier','monthly warning fires');
plant('quota-reset-contract','src/membership-errors.ts','...(resetAt?{resetAt}:{}),','','inference-routes','hunt admission refuses');
plant('trial-eligibility','sql/035_free_tier.sql',"'trialEligible',e.trial_started_at is null and not exists(select 1 from entitlement_purchases where user_id=p_user)","'trialEligible',true",'free-tier','trial allowances');
plant('admin-month','src/admin.ts','month:{monthStart:iso(r.month_start),spendUsd:num(r.month_usd),ceilingUsd:monthlyUsd??null,percent:monthlyUsd===undefined?null:num(r.month_usd)/monthlyUsd*100},','','admin','MG0177 admin');
for(const [name,from,to] of [['price-month','monthlyUsdCents:999','monthlyUsdCents:1000'],['price-year','annualUsdCents:5999','annualUsdCents:6000'],['trial-days','trialDays:14','trialDays:15']])plant(name,'src/entitlements.ts',from,to,'storekit-config','owner-approved');

const previous=process.argv[3]==='--resume'?fs.readFileSync(path.join(logs,'plants.log'),'utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).filter(p=>p.plant):[];
const completed=new Set([...new Map(previous.map(p=>[p.plant,p])).values()].filter(p=>p.killed).map(p=>p.plant));
const selected=process.argv[3]==='--resume'?plants.filter(p=>!completed.has(p.name)):process.argv[3]?plants.filter(p=>new RegExp(process.argv[3]).test(p.name)):plants;
if(!selected.length)throw Error('No plants matched');
const originals=new Map([...new Set(plants.map(p=>p.file))].map(f=>[f,fs.readFileSync(path.join(root,f))]));
const sha=b=>createHash('sha256').update(b).digest('hex');
const restore=()=>{for(const [file,bytes] of originals)if(sha(fs.readFileSync(path.join(root,file)))!==sha(bytes))fs.writeFileSync(path.join(root,file),bytes);};
const log=s=>{fs.appendFileSync(path.join(logs,'plants.log'),s+'\n');process.stdout.write(s+'\n');};
function run(p,phase){
  const args=[path.join(root,'node_modules/vitest/vitest.mjs'),'run',`test/${p.test}.test.ts`,'--maxWorkers=2','--minWorkers=1','--cache=false',...(p.selector?['-t',p.selector]:[])];
  const r=spawnSync(process.execPath,args,{cwd:path.join(root,'apps/api'),encoding:'utf8',timeout:120000,env:{...process.env,NO_COLOR:'1'}});
  fs.writeFileSync(path.join(logs,`${p.name}-${phase}.log`),(r.stdout||'')+(r.stderr||'')+(r.error?String(r.error):''));
  return r;
}
let failed=0;
try{
  for(const p of selected){
    restore();
    for(const [file,bytes] of originals)if(sha(fs.readFileSync(path.join(root,file)))!==sha(bytes))throw Error('Baseline byte mismatch');
    const baseline=run(p,'baseline');
    const passed=Number((baseline.stdout||'').match(/Tests\s+(\d+) passed/)?.[1]??0);
    if(baseline.status!==0||passed<1)throw Error(`Baseline is not green or has no matching tests: ${p.name}`);
    const base=originals.get(p.file).toString('utf8').replace(/\r\n/g,'\n');if(!base.includes(p.from))throw Error(`Mutation anchor missing: ${p.name}`);
    fs.writeFileSync(path.join(root,p.file),base.split(p.from).join(p.to));
    const mutant=run(p,'plant');restore();
    const killed=mutant.status!==0&&!mutant.error&&/AssertionError|expected .* to |expected.*length|Received promise resolved/.test((mutant.stdout||'')+(mutant.stderr||''));
    log(JSON.stringify({plant:p.name,baselineExit:baseline.status,plantExit:mutant.status,killed,restored:true}));if(!killed)failed++;
  }
}finally{
  restore();
  fs.writeFileSync(path.join(logs,'sabotage-restoration.json'),JSON.stringify([...originals].map(([file,bytes])=>({file,baselineSha256:sha(bytes),restoredSha256:sha(fs.readFileSync(path.join(root,file)))})),null,2)+'\n');
}
log(JSON.stringify({defined:plants.length,plants:selected.length,killed:selected.length-failed,failed,previouslyKilled:completed.size}));process.exitCode=failed?1:0;
