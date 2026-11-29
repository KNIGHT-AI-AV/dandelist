/* Local, sequential mutations against synthetic tests only; always restores original bytes. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const logs = path.resolve(process.argv[2]);
fs.mkdirSync(logs, { recursive: true });
const plants = [];
const plant = (name, file, from, to, test, selector, app = 'api') => plants.push({ name, file, from, to, test, selector, app });
plant('A1-client-day', 'apps/api/src/picks.ts', '{day},`pick_${day}`', '{utcDay:now.toISOString().slice(0,10)},`pick_${now.toISOString().slice(0,10)}`', 'picks', 'client pick day admission');
plant('A2-deleting', 'apps/api/src/billing/stripe.ts', 'if (["active", "past_due", "incomplete", "trialing"].includes(sub.status))', 'if (!mapping && sub.metadata?.user_id && ["active", "past_due", "incomplete"].includes(sub.status))', 'stripe-billing', 'deletion race queues');
const originals = new Map(plants.map(p => [p.file, fs.readFileSync(path.join(root, p.file))]));
const results = [];
function run(p, suffix) {
  const binary = path.join(root, 'node_modules/vitest/vitest.mjs');
  const test = p.app === 'api' ? `test/${p.test}.test.ts` : `lib/membership/${p.test}.test.ts`;
  const r = spawnSync(process.execPath, [binary, 'run', test, '-t', p.selector, '--maxWorkers=1', '--minWorkers=1', '--cache=false'], { cwd: path.join(root, 'apps', p.app), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const output = (r.stdout || '') + (r.stderr || '');
  fs.writeFileSync(path.join(logs, `${p.name}-${suffix}.log`), output);
  return { status: r.status, nonempty: /[1-9]\d* passed/.test(output), assertion: /AssertionError|expected .* to|FAIL .* >/.test(output) };
}
try {
  for (const p of plants.filter(p => !process.argv[3] || p.name.startsWith(process.argv[3]))) {
    const baseline = run(p, 'baseline');
    if (baseline.status !== 0 || !baseline.nonempty) throw Error(`${p.name}: baseline not green`);
    const original = originals.get(p.file), source = original.toString();
    if (!source.includes(p.from)) throw Error(`${p.name}: anchor missing`);
    let mutated;
    try { fs.writeFileSync(path.join(root, p.file), source.replace(p.from, p.to)); mutated = run(p, 'plant'); }
    finally { fs.writeFileSync(path.join(root, p.file), original); }
    const killed = mutated.status !== 0 && mutated.assertion;
    results.push({ name: p.name, baseline, mutated, killed });
    console.log(`${p.name}: ${killed ? 'KILLED' : 'SURVIVED'}`);
    if (!killed) throw Error(`${p.name}: survivor`);
  }
} finally {
  for (const [file, bytes] of originals) fs.writeFileSync(path.join(root, file), bytes);
  const hash = b => createHash('sha256').update(b).digest('hex');
  fs.writeFileSync(path.join(logs, 'restoration.json'), JSON.stringify([...originals].map(([file, bytes]) => ({ file, before: hash(bytes), after: hash(fs.readFileSync(path.join(root, file))) })), null, 2));
  fs.writeFileSync(path.join(logs, 'summary.json'), JSON.stringify(results, null, 2));
}
