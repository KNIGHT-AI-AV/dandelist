// Build-time only: published TypeScript constants become plain HTML, with no script or app runtime.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const mobile = path.resolve(__dirname, '..');
// Loads one of this repository's legal constant files. Each has a sole import, and it is `import type` (erased).
function load(name) {
  const file = path.join(mobile, name);
  const source = fs.readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = new Module(file);
  loaded._compile(js, file);
  return loaded.exports;
}
// Which text the static pages publish follows lib/drafts/legal.ts: the membership wording (lib/legal.ts) only when the
// server's public features say membership is on; the published text when it is off, missing or unreadable.
const membershipLive = features => features !== null && typeof features === 'object' && features.membership === true;
function documents(membership) {
  if (membership) {
    const l = load('lib/legal.ts');
    return { privacy: l.PRIVACY, privacyUpdated: l.PRIVACY_UPDATED, terms: l.TERMS, termsUpdated: l.TERMS_UPDATED };
  }
  const p = load('lib/legal-published.ts');
  return { privacy: p.PUBLISHED_PRIVACY, privacyUpdated: p.PUBLISHED_PRIVACY_UPDATED, terms: p.PUBLISHED_TERMS, termsUpdated: p.PUBLISHED_TERMS_UPDATED };
}
const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function render(title, updated, sections) {
  const content = sections.map(s => `<section${s.id ? ` id="${escape(s.id)}"` : ''}><h2>${escape(s.heading)}</h2>${s.body.map(p => `<p>${escape(p)}</p>`).join('')}</section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(title)}</title><style>body{margin:0 auto;max-width:48rem;padding:2rem 1.5rem;background:#f5f0e6;color:#171b18;font:18px/1.6 system-ui}h1,h2{line-height:1.2}section{margin-top:2rem}</style></head><body><main><h1>${escape(title)}</h1><p>${escape(updated)}</p>${content}</main></body></html>\n`;
}
function legalPages({ membership = false } = {}) {
  const d = documents(membership === true), deletion = d.privacy.filter(s => s.id === 'deletion');
  if (deletion.length !== 1) throw Error('The deletion section must exist exactly once');
  return {
    'privacy.html': render('Privacy', d.privacyUpdated, d.privacy),
    'terms.html': render('Terms', d.termsUpdated, d.terms),
    'delete-account.html': render(deletion[0].heading, d.privacyUpdated, deletion),
  };
}
function writeLegal(dir = path.join(mobile, 'dist'), options = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, html] of Object.entries(legalPages(options))) fs.writeFileSync(path.join(dir, name), html);
}
module.exports = { legalPages, writeLegal, membershipLive };
// scripts/deploy-web.mjs sets DANDELIST_LEGAL_MEMBERSHIP=1 after reading the live API's public features.
if (require.main === module) writeLegal(undefined, { membership: process.env.DANDELIST_LEGAL_MEMBERSHIP === '1' });
