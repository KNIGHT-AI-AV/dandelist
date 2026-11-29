import { verify, published, ROOT } from './core.mjs';
try { const root = process.argv[2] ?? ROOT; console.log(JSON.stringify({ ...verify(root), published: published(root) }, null, 2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
