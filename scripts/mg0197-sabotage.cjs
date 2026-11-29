// Offline assertion-only mutation checks. Always restore exact original bytes, including on failure.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process'), { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..'), logs = path.resolve(process.argv[2]);
const plants = [];
const add = (name, file, from, to, app, test, selector = 'MG0197') => plants.push({ name, file, from, to, app, test, selector });
add('01-replay-images', 'apps/mobile/lib/analytics.native.tsx', 'maskAllImages: true', 'maskAllImages: false', 'mobile', 'lib/analytics-native-privacy.test.ts');
add('01-replay-text', 'apps/mobile/lib/analytics.native.tsx', 'maskAllTextInputs: true', 'maskAllTextInputs: false', 'mobile', 'lib/analytics-native-privacy.test.ts');
add('02-microphone-plugin', 'apps/mobile/app.json', '"recordAudioAndroid": false', '"recordAudioAndroid": true', 'mobile', 'components/voice/permissions.test.ts');
add('02-recorder', 'apps/mobile/components/voice/recorder-off.ts', 'supported: false', 'supported: true', 'mobile', 'components/voice/permissions.test.ts');
add('03-tablet', 'apps/mobile/app.json', '"supportsTablet": false', '"supportsTablet": true', 'mobile', 'lib/iphone-only.test.ts');
add('04-consent-route', 'apps/mobile/components/consent-gate.tsx', '"consent", "delete-account",', '"consent",', 'mobile', 'components/consent-gate.test.ts', 'closes to a navigator');
add('04-consent-link', 'apps/mobile/app/consent.tsx', '          <QuietButton label="Delete account" color={p.danger} onPress={() => router.push("/delete-account")} />', '          <QuietButton label="Delete account" color={p.danger} onPress={() => router.push("/legal")} />', 'mobile', 'components/consent-deletion.test.tsx');
add('05-email-codes', 'apps/api/src/app.ts', 'delete from email_codes where email in (select email from gone)', 'delete from email_codes where false', 'api', 'test/auth.test.ts');
add('05-spend-identifier', 'apps/api/sql/030_shared_spend.sql', 'set user_id = null where user_id = old.id::text', 'set user_id = user_id where user_id = old.id::text', 'api', 'test/auth.test.ts');
add('06-off', 'apps/api/src/oauth.ts', 'if (!cfg?.apple?.revocation) return undefined;', 'if (false) return undefined;', 'api', 'test/oauth.test.ts', 'MG0197.*disabled native');
add('06-encryption', 'apps/api/src/oauth.ts', 'return jwt.encrypt(key);', 'return Promise.resolve(JSON.stringify(s));', 'api', 'test/oauth.test.ts', 'MG0197.*stores encrypted');
add('06-revoke', 'apps/api/src/oauth.ts', 'token_type_hint: "refresh_token"', 'token_type_hint: "access_token"', 'api', 'test/oauth.test.ts', 'MG0197.*stores encrypted');
add('06-token-logs', 'apps/api/src/oauth.ts', 'catch { console.warn("Apple token revocation failed"); }', 'catch (e) { console.warn("Apple token revocation failed", e); }', 'api', 'test/oauth.test.ts', 'MG0197.*revoke failure \\(throw\\)');
add('06-env-group', 'apps/api/src/env.ts', 'if (appleSignIn.some(Boolean))', 'if (appleSignIn.every(Boolean))', 'api', 'test/oauth.test.ts', 'MG0197.*all-or-none');
add('06-mobile-code', 'apps/mobile/lib/auth.tsx', '...(credential.authorizationCode ? { authorizationCode: credential.authorizationCode } : {})', '...{}', 'mobile', 'lib/auth-apple-code.test.ts');
add('07-legal-wording', 'apps/mobile/scripts/export-legal.cjs', '${escape(p)}</p>', '${escape(p)} changed</p>', 'mobile', 'lib/legal-static.test.ts');
add('08-selected-reply', 'apps/mobile/components/help.tsx', 'currentSignIn, reply);', 'currentSignIn);', 'mobile', 'components/help.test.ts');
add('08-report-storage', 'apps/api/src/help.ts', '...(body.data.reply ? { reply:', '...(false ? { reply:', 'api', 'test/help.test.ts');
const chosen = plants.filter(p => !process.argv[3] || new RegExp(process.argv[3]).test(p.name));
if (!chosen.length) throw Error('No plants selected');
fs.mkdirSync(logs, { recursive: true });
const originals = new Map(chosen.map(p => [p.file, fs.readFileSync(path.join(root, p.file))])), results = [];
function run(p, suffix) {
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', p.test, '-t', p.selector, '--maxWorkers=1', '--minWorkers=1', '--cache=false'], {
    cwd: path.join(root, 'apps', p.app), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', EXPO_OFFLINE: '1', CI: '1' },
  });
  const output = (r.stdout || '') + (r.stderr || '');
  fs.writeFileSync(path.join(logs, `${p.name}-${suffix}.log`), output);
  return { status: r.status, nonempty: /[1-9]\d* passed/.test(output), assertion: /AssertionError/.test(output) };
}
try {
  for (const p of chosen) {
    const baseline = run(p, 'baseline');
    if (baseline.status !== 0 || !baseline.nonempty) throw Error(`${p.name}: baseline failed`);
    const bytes = originals.get(p.file), source = bytes.toString();
    if (!source.includes(p.from)) throw Error(`${p.name}: missing anchor`);
    let mutant;
    try { fs.writeFileSync(path.join(root, p.file), source.replace(p.from, p.to)); mutant = run(p, 'plant'); }
    finally { fs.writeFileSync(path.join(root, p.file), bytes); }
    const killed = mutant.status !== 0 && mutant.assertion;
    results.push({ name: p.name, baseline, mutant, killed });
    console.log(`${p.name}: ${killed ? 'KILLED' : 'SURVIVED'}`);
    if (!killed) throw Error(`${p.name}: survivor`);
  }
} finally {
  const hash = b => createHash('sha256').update(b).digest('hex');
  for (const [file, bytes] of originals) fs.writeFileSync(path.join(root, file), bytes);
  const suffix = process.argv[3]?.replace(/[^a-z0-9-]/gi, '') || 'all';
  fs.writeFileSync(path.join(logs, `plants-${suffix}.json`), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(logs, `restoration-${suffix}.json`), JSON.stringify([...originals].map(([file, bytes]) => ({ file, before: hash(bytes), after: hash(fs.readFileSync(path.join(root, file))) })), null, 2));
}
