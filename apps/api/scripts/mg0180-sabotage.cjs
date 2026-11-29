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
