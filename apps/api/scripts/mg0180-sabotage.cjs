// Offline, sequential mutations. Never run concurrently with source edits or other gates.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const logs = path.resolve(process.argv[2]);
fs.mkdirSync(logs, { recursive: true });
const plants = [];
const add = (name, file, from, to, app, test, selector) => plants.push({ name, file, from, to, app, test, selector });
const stripe = 'apps/api/src/billing/stripe.ts';
add('A1-ignore', stripe, 'if (!mapping && !known && !dandelistPrice', 'if (false && !mapping && !known && !dandelistPrice', 'api', 'test/stripe-billing.test.ts', 'F4 foreign');
add('A1-mapped', stripe, 'if (!mapping && !known && !dandelistPrice', 'if (!known && !dandelistPrice', 'api', 'test/stripe-billing.test.ts', 'F4 .*Dandelist customer');
add('A1-history', stripe, '!mapping && !known && !dandelistPrice', '!mapping && !dandelistPrice', 'api', 'test/stripe-billing.test.ts', 'F4 known');
add('A1-verified-deletion', stripe, '!known && !dandelistPrice &&', '!known &&', 'api', 'test/stripe-billing.test.ts', 'unmapped verified subscription queues');
add('A1-quantity', stripe, 'if (!plan || line.quantity !== 1)', 'if (!plan)', 'api', 'test/stripe-billing.test.ts', 'F4 mapped Dandelist quantity');

const policy = 'apps/api/src/membership-schedule.ts';
add('A2-eligible', policy, 'return paid && cycle !== null &&', 'return false && paid && cycle !== null &&', 'api', 'test/upsell-schedule.test.ts', 'S17 acknowledges');
add('A2-once', policy, '["shown","opened"].includes(e.action) && e.cycle === cycle', 'false && e.cycle === cycle', 'api', 'test/upsell-schedule.test.ts', 'S17 acknowledges');
add('A2-cycle', policy, '`purchase:${purchase.platform}:${purchase.external_key}`', '`purchase`', 'api', 'test/upsell-schedule.test.ts', 'S17 trial replay');
add('A2-free', policy, 'if (surface === "S17" && ["shown","opened"].includes(action)', 'if (false && surface === "S17" && ["shown","opened"].includes(action)', 'api', 'test/upsell-schedule.test.ts', 'S17 free accounts');
add('A2-client', 'apps/mobile/lib/membership/state.ts', '["S11","S15","S16","S17"].includes(id)', '["S11","S15","S16"].includes(id)', 'mobile', 'lib/membership/state.test.ts', 'S17 verified welcome');

const ui='apps/mobile/lib/membership/provider.tsx',state='apps/mobile/lib/membership/state.ts';
const sheet='apps/mobile/components/membership/membership-sheet.tsx',frame='apps/mobile/components/membership/frame.tsx';
const surfaceTests='components/membership/surfaces.test.tsx',providerTests='lib/membership/provider.test.tsx';
const mobile=(name,file,from,to,test,selector)=>add(`B-${name}`,file,from,to,'mobile',test,selector);
mobile('exact-200',state,'res.status===200?parse','res.ok?parse','lib/membership/state.test.ts','only an exact 200');
mobile('consent',ui,'auth.status==="signedIn"&&consent.state==="accepted"','auth.status==="signedIn"',providerTests,'consent .*performs no');
mobile('ack-before-display',ui,'if(!ack||currentSignIn()!==at','if(false||currentSignIn()!==at',providerTests,'stale acknowledgement');
mobile('stale-claim',state,'if(res.status!==204){await this.refresh();return false;}','if(false){await this.refresh();return false;}',providerTests,'stale acknowledgement');
mobile('owner',state,'if(seq===this.request && owner===this.owner)this.publish(value','if(true)this.publish(value','lib/membership/state.test.ts','state clears immediately');
mobile('G3',ui,'const permitted=()=>schedule.canPresent(context());','const permitted=()=>true;',providerTests,'G3 blocks');
mobile('native-display',sheet,'const sales=web&&canSell(m)','const sales=canSell(m)',surfaceTests,'native .*shows facts');
mobile('native-action',ui,'if(Platform.OS!=="web"||purchase.current||!m','if(purchase.current||!m',providerTests,'native .*never invokes');
mobile('native-portal',ui,'if(Platform.OS!=="web"||purchase.current||!current().value','if(purchase.current||!current().value',providerTests,'native member cannot');
mobile('S8-billed','apps/mobile/components/membership/member-card.tsx','platformName(m.billing?.platform)','copy.platformUnknown',surfaceTests,'S8 native member billed');
mobile('G7-yearly','apps/mobile/components/membership/member-card.tsx','m.billing.plan==="monthly"&&m.available===true','m.billing.plan==="monthly"',surfaceTests,'G7 retains web management');
mobile('store-trial','apps/mobile/components/membership/member-card.tsx','?copy.trialDate:copy.trialUntil','?copy.trialUntil:copy.trialUntil',surfaceTests,'store trials show');
mobile('members','apps/mobile/lib/membership/words.ts','m.tier==="free" && m.available','m.available',surfaceTests,'G2 rendered');
mobile('G7','apps/mobile/lib/membership/words.ts','m.available===true &&','true &&',surfaceTests,'G7 AI unavailable');
mobile('billing-refusal',ui,'||display?.information)return;','||false)return;',providerTests,'turns an open sales');
mobile('billing-label',sheet,'display.billedBy?<MemberText>','false?<MemberText>',surfaceTests,'already-member information');
mobile('billed-price','apps/mobile/components/membership/plan-cards.tsx','size={type.title2.fontSize}','size={type.footnote.fontSize}',surfaceTests,'billed prices are');
mobile('trial-terms',sheet,'{m.trialEligible?<MemberText style={type.footnote}>','{false?<MemberText style={type.footnote}>',surfaceTests,'trial belongs');
mobile('terms',sheet,'label={copy.terms}','label={copy.privacy}',surfaceTests,'G6 rendered');
mobile('close-first',frame,'{/* First in source','<QuietButton label={copy.notNow} onPress={onClose}/>{/* First in source',surfaceTests,'G6 rendered');
mobile('not-now',frame,'label={copy.notNow}','label={copy.close}',surfaceTests,'G6 rendered');
mobile('free-path',frame,'{copy.freePath}','{null}',surfaceTests,'G6 rendered');
mobile('no-toggle','apps/mobile/components/membership/plan-cards.tsx','return <View accessibilityRole="radiogroup"','return <View accessibilityRole="switch"',surfaceTests,'G6 rendered');
mobile('limit-free','apps/mobile/components/membership/limit-sheet.tsx','label={copy.saveFree}','label={copy.notNow}',surfaceTests,'S4 keeps');
mobile('free-prefill','apps/mobile/lib/membership/continuation.ts','=>ready&&typeof name','=>typeof name','lib/membership/continuation.test.ts','manual free path stays unchanged');
mobile('limit-reset','apps/mobile/components/membership/limit-sheet.tsx','date:localDate(date)','date:""',surfaceTests,'S4 keeps');
mobile('limit-resume',ui,'action.resume();return;','return;',providerTests,'S4 resumes once');
mobile('S17-close','apps/mobile/components/membership/member-welcome.tsx','<Frame welcome onClose={onClose}>','<Frame welcome onClose={onContinue}>',surfaceTests,'S17 close and Not now');
mobile('S17-dismiss',ui,'if(shown)void membership.record(shown.surface,"dismissed");','/* dismissal removed */',providerTests,'S17 dismissal records');
mobile('S17-converted',ui,'void membership.record("S17","converted");','/* conversion removed */',providerTests,'S4 resumes once');
mobile('limit-compact',ui,'surface==="S4"&&seenLimit.current','false&&seenLimit.current',providerTests,'S4 second attempt');
mobile('meter','apps/mobile/components/membership/allowance-meter.tsx','return ui.value?<AllowanceMeterView','return false?<AllowanceMeterView',surfaceTests,'S2 rendered meter');
mobile('S14','apps/mobile/components/membership/web-pill.tsx','Platform.OS==="web"&&ui.value','false&&ui.value',surfaceTests,'S14 only exists');
mobile('fresh-key','apps/mobile/lib/membership/words.ts','`membership_${Date.now().toString(36)}_${(++actions).toString(36)}_${Math.random().toString(36).slice(2,12)}`','"membership_duplicate_key"','lib/membership/checkout.test.ts','fresh keys belong');
mobile('409',ui,'if(e.status===409&&','if(false&&','lib/membership/provider.test.tsx','409 duplicate refreshes');
mobile('reduced-motion',frame,'...(reduced?{}:','...(false?{}:',surfaceTests,'reduced motion uses');
mobile('dynamic-type','apps/mobile/components/membership/plan-cards.tsx','fontScale>1.1?','false?',surfaceTests,'Dynamic Type uses');
mobile('wrap-label',sheet,'commit accent wrap label=','commit accent label=',surfaceTests,'Dynamic Type uses');
mobile('contrast','apps/mobile/lib/palette.ts','membershipMuted: `rgba(${b.inkRgb}, ${b.ink2 ?? 0.76})`','membershipMuted: `rgba(${b.inkRgb}, 0.2)`','lib/palette.test.ts','membership text and primary');
mobile('server-confirmation','apps/mobile/lib/membership/checkout.ts','value?.tier==="member"','value!==null','lib/membership/checkout.test.ts','return waits for');
mobile('same-tab','apps/mobile/lib/membership/checkout.ts','window.location.assign(url)','window.open(url,"_blank")','lib/membership/checkout.test.ts','billing navigation stays');
mobile('return-timeout','apps/mobile/lib/membership/checkout.ts','const deadline=now()+60000','const deadline=now()+1500','lib/membership/checkout.test.ts','return waits for');
mobile('preview-guard','apps/mobile/app/dev/membership-preview.tsx','if(!__DEV__)return null;','if(false)return null;','lib/membership/production.test.tsx','preview returns nothing');
mobile('preview-map','apps/mobile/metro.config.js','/[/\\\\]app[/\\\\]dev[/\\\\]/','/never-match-dev-route/','lib/membership/production.test.tsx','production Metro excludes');
mobile('copy','apps/mobile/lib/membership/copy.json','"status": "UNCLEANED"','"status": "CLEANED"','lib/membership/production.test.tsx','all membership copy');
add('B-G4-day',policy,'!shownSheets.some(e => time(e.at)>now-DAY)','true','api','test/upsell-schedule.test.ts','G4 one sheet per');
add('B-G4-week',policy,'length<2;','length<3;','api','test/upsell-schedule.test.ts','G4 rolling windows');
add('B-G5',policy,'dismissals.length>=2 ? 30*DAY','dismissals.length>=2 ? 7*DAY','api','test/upsell-schedule.test.ts','G5 .*dismissals backs off');
add('B-trial-G7','apps/api/src/billing/routes.ts','if (options.membership && !options.available?.())','if (false && options.membership && !options.available?.())','api','test/stripe-billing.test.ts','web trial refuses unavailable');
add('B-trial-flag-off','apps/api/src/billing/routes.ts','if (options.membership && !options.available?.())','if (!options.available?.())','api','test/billing-routes.test.ts','starts one fixed web');

mobile('R2-config','apps/mobile/metro.config.js','process.env.DANDELIST_LOCAL_JUNCTIONS === "1"','true','lib/membership/production.test.tsx','R2 default Metro');
mobile('R2-sheet-width',frame,'Platform.OS==="web"?560:layout.column','Platform.OS==="web"?960:layout.column',surfaceTests,'R2 desktop web sheets');
mobile('R2-card-width','apps/mobile/components/membership/member-card.tsx','maxWidth:420','maxWidth:960',surfaceTests,'R2 .*identity card');
mobile('R2-welcome-footer','apps/mobile/components/membership/member-welcome.tsx','welcome footer="none"','welcome footer="sales"',surfaceTests,'R2 S17');
mobile('R2-return-footer','apps/mobile/components/membership/return-status.tsx','footer="none"','footer="sales"',surfaceTests,'R2 return confirmed');
mobile('R2-return-body','apps/mobile/components/membership/return-status.tsx','state==="confirmed"?copy.returnConfirmedBody','state==="confirmed"?copy.returnBody',surfaceTests,'R2 return confirmed');
mobile('R2-information-footer',sheet,':sales?"sales":"close"',':sales?"sales":"sales"',surfaceTests,'R2 .*information sheet');
mobile('R2-limit-footer',sheet,'display.surface==="S4"?"none"','display.surface==="S4"?"sales"',surfaceTests,'R2 S4 keeps');
mobile('R2-zero-cap','apps/mobile/components/membership/allowance-meter.tsx','if(a.cap===0)return null;','if(false && a.cap===0)return null;',surfaceTests,'R2 zero-cap');
mobile('R2-meter-nouns','apps/mobile/components/membership/allowance-meter.tsx','copy[`${kind}Allowance`]','copy[kind]',surfaceTests,'R2 .*meter uses lowercase');

const chosen = plants.filter(p => !process.argv[3] || new RegExp(process.argv[3]).test(p.name));
if (!chosen.length) throw Error('No plants selected');
const originals = new Map(chosen.map(p => [p.file, fs.readFileSync(path.join(root, p.file))]));
const results = [];
function run(p, suffix) {
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', p.test, '-t', p.selector, '--maxWorkers=1', '--minWorkers=1', '--cache=false'], {
    cwd: path.join(root, 'apps', p.app), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  const output = (r.stdout || '') + (r.stderr || '');
  fs.writeFileSync(path.join(logs, `${p.name}-${suffix}.log`), output);
  return { status: r.status, nonempty: /[1-9]\d* passed/.test(output), assertion: /AssertionError/.test(output) };
}
try {
  for (const p of chosen) {
    const baseline = run(p, 'baseline');
    if (baseline.status !== 0 || !baseline.nonempty) throw Error(`${p.name}: baseline not green`);
    const bytes = originals.get(p.file), source = bytes.toString();
    if (!source.includes(p.from)) throw Error(`${p.name}: anchor missing`);
    let mutated;
    try { fs.writeFileSync(path.join(root, p.file), source.replace(p.from, p.to)); mutated = run(p, 'plant'); }
    finally { fs.writeFileSync(path.join(root, p.file), bytes); }
    const killed = mutated.status !== 0 && mutated.assertion;
    results.push({ name: p.name, baseline, mutated, killed });
    console.log(`${p.name}: ${killed ? 'KILLED' : 'SURVIVED'}`);
    if (!killed) throw Error(`${p.name}: survivor`);
  }
} finally {
  const hash = b => createHash('sha256').update(b).digest('hex');
  for (const [file, bytes] of originals) fs.writeFileSync(path.join(root, file), bytes);
  fs.writeFileSync(path.join(logs, 'restoration.json'), JSON.stringify([...originals].map(([file, bytes]) => ({ file, before: hash(bytes), after: hash(fs.readFileSync(path.join(root, file))) })), null, 2));
  fs.writeFileSync(path.join(logs, 'summary.json'), JSON.stringify(results, null, 2));
}
