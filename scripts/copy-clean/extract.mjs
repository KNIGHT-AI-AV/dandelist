import { extract, ROOT, DEFAULT_DIR } from './core.mjs';
try { console.log(JSON.stringify(extract(process.argv[3] ?? ROOT, process.argv[2] ?? DEFAULT_DIR), null, 2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
