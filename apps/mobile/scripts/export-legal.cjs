// Build-time only: published TypeScript constants become plain HTML, with no script or app runtime.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const mobile = path.resolve(__dirname, '..');
function published() {
  const file = path.join(mobile, 'lib/legal-published.ts');
  const source = fs.readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = new Module(file);
  loaded._compile(js, file); // Only this repository's constants; its sole import is erased (import type).
  return loaded.exports;
}
const escape = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function render(title, updated, sections) {
  const content = sections.map(s => `<section${s.id ? ` id="${escape(s.id)}"` : ''}><h2>${escape(s.heading)}</h2>${s.body.map(p => `<p>${escape(p)}</p>`).join('')}</section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(title)}</title><style>body{margin:0 auto;max-width:48rem;padding:2rem 1.5rem;background:#f5f0e6;color:#171b18;font:18px/1.6 system-ui}h1,h2{line-height:1.2}section{margin-top:2rem}</style></head><body><main><h1>${escape(title)}</h1><p>${escape(updated)}</p>${content}</main></body></html>\n`;
}
function legalPages() {
  const p = published(), deletion = p.PUBLISHED_PRIVACY.filter(s => s.id === 'deletion');
  if (deletion.length !== 1) throw Error('Published deletion section must exist exactly once');
  return {
    'privacy.html': render('Privacy', p.PUBLISHED_PRIVACY_UPDATED, p.PUBLISHED_PRIVACY),
    'terms.html': render('Terms', p.PUBLISHED_TERMS_UPDATED, p.PUBLISHED_TERMS),
    'delete-account.html': render(deletion[0].heading, p.PUBLISHED_PRIVACY_UPDATED, deletion),
  };
}
function writeLegal(dir = path.join(mobile, 'dist')) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, html] of Object.entries(legalPages())) fs.writeFileSync(path.join(dir, name), html);
}
module.exports = { legalPages, writeLegal };
if (require.main === module) writeLegal();
