import { verify, ROOT } from './core.mjs';
try { console.log(JSON.stringify(verify(process.argv[2] ?? ROOT), null, 2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
