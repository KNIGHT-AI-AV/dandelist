import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript'); // Existing root dependency; never install for this workflow.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_DIR = 'C:/Users/Copper Mile/knight-reports/dandelist/mg0182-clean';
export const RECEIPT = 'docs/membership-copy-receipt.json';
export const SOURCES = [
  'apps/mobile/lib/membership/copy.json',
  'apps/api/src/membership-copy.ts',
  'apps/api/src/billing/email-copy.ts',
  'apps/mobile/lib/legal.ts',
  'docs/membership-store-copy.json',
];
/**
 * Already-published text, kept byte-for-byte as it shipped: excluded from the manifest (never sent for cleaning) and
 * marked by one status declaration that must read "PUBLISHED". Its own test pins it to the shipped commit, so an edit
 * fails there and has to become new text in a cleaned source instead.
 */
export const PUBLISHED = { 'apps/mobile/lib/legal-published.ts': 'PUBLISHED_LEGAL_COPY_STATUS' };
export const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
export const delimiter = id => `[DANDELIST_COPY ${id}]`;
const placeholders = text => text.match(/\{[^{}\r\n]*\}|[{}]/g) ?? [];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function insist(ok, message) { if (!ok) throw new Error(`COPY RECEIPT: ${message}`); }
function read(root, source) {
  const target = path.join(root, source);
  insist(!fs.lstatSync(target).isSymbolicLink(), `source is a link: ${source}`);
  return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(target));
}
const unbox = node => ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unbox(node.expression) : node;

/** Parse only declared copy exports. Source spans let apply preserve surrounding code and formatting. */
export function scan(root = ROOT, proposed) {
  const items = [], statuses = [], originals = new Map();
  for (const source of SOURCES) {
    const content = proposed?.get(source) ?? read(root, source);
    originals.set(source, content);
    const sf = ts.createSourceFile(source, content, ts.ScriptTarget.Latest, true, source.endsWith('.json') ? ts.ScriptKind.JSON : ts.ScriptKind.TS);
    insist(!sf.parseDiagnostics.length, `cannot parse ${source}`);
    const add = (key, node, status = false) => {
      let value = unbox(node);
      if (ts.isArrowFunction(value)) value = unbox(value.body);
      let text, variables = [];
      if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) text = value.text;
      else if (ts.isTemplateExpression(value)) {
        text = value.head.text;
        for (const span of value.templateSpans) {
          insist(ts.isIdentifier(span.expression), `unsupported template in ${source}:${key}`);
          variables.push(span.expression.text);
          text += `{${span.expression.text}}${span.literal.text}`;
        }
      } else throw new Error(`COPY RECEIPT: expected literal copy at ${source}:${key}`);
      insist(text.trim() === text && text.length > 0, `empty or padded text at ${source}:${key}`);
      const entry = { source, key, text, start: value.getStart(sf), end: value.end, variables };
      if (status) statuses.push(entry);
      else {
        insist(!text.includes('[DANDELIST_COPY'), `reserved delimiter in ${source}:${key}`);
        items.push({ id: `DL${String(items.length + 1).padStart(4, '0')}`, ...entry, sha256: sha256(text) });
      }
    };
    const object = (node, prefix) => {
      node = unbox(node);
      insist(ts.isObjectLiteralExpression(node), `expected copy object at ${source}:${prefix}`);
      for (const prop of node.properties) {
        insist(ts.isPropertyAssignment(prop), `unsupported copy property at ${source}:${prefix}`);
        const key = prop.name.text, name = prefix ? `${prefix}.${key}` : key;
        if (ts.isObjectLiteralExpression(unbox(prop.initializer))) object(prop.initializer, name);
        else add(name, prop.initializer, key === 'status');
      }
    };
    if (source.endsWith('.json')) {
      object(sf.statements[0].expression, '');
      continue;
    }
    const declarations = new Map();
    for (const stmt of sf.statements) if (ts.isVariableStatement(stmt)) for (const d of stmt.declarationList.declarations) declarations.set(d.name.getText(sf), d.initializer);
    const take = name => { insist(declarations.has(name), `missing export ${source}:${name}`); return declarations.get(name); };
    if (source.endsWith('/legal.ts')) {
      add('LEGAL_COPY_STATUS', take('LEGAL_COPY_STATUS'), true);
      for (const doc of ['PRIVACY', 'TERMS']) {
        add(`${doc}_UPDATED`, take(`${doc}_UPDATED`));
        const array = unbox(take(doc));
        insist(ts.isArrayLiteralExpression(array), `expected ${doc} sections`);
        array.elements.forEach((section, i) => {
          insist(ts.isObjectLiteralExpression(section), 'expected legal section');
          let heading = false, body = false;
          for (const prop of section.properties) {
            insist(ts.isPropertyAssignment(prop), 'unsupported legal property');
            const key = prop.name.text;
            if (key === 'heading') { add(`${doc}.${i}.heading`, prop.initializer); heading = true; }
            else if (key === 'body') {
              insist(ts.isArrayLiteralExpression(prop.initializer), 'expected legal paragraphs');
              prop.initializer.elements.forEach((para, j) => add(`${doc}.${i}.body.${j}`, para));
              body = prop.initializer.elements.length > 0;
            } else insist(key === 'id', `unknown legal field ${key}`);
          }
          insist(heading && body, `incomplete legal section ${doc}.${i}`);
        });
      }
      add('CHAT_CONTINUITY_PRIVACY', take('CHAT_CONTINUITY_PRIVACY'));
    } else if (source.endsWith('/email-copy.ts')) {
      add('MEMBERSHIP_EMAIL_COPY_STATUS', take('MEMBERSHIP_EMAIL_COPY_STATUS'), true);
      object(take('MEMBERSHIP_EMAIL_COPY'), 'MEMBERSHIP_EMAIL_COPY');
      object(take('MEMBERSHIP_PRICE_COPY'), 'MEMBERSHIP_PRICE_COPY');
    } else {
      add('MEMBERSHIP_COPY_STATUS', take('MEMBERSHIP_COPY_STATUS'), true);
      object(take('MEMBERSHIP_COPY'), 'MEMBERSHIP_COPY');
    }
  }
  insist(new Set(items.map(x => `${x.source}:${x.key}`)).size === items.length, 'duplicate source keys');
  insist(SOURCES.every(source => statuses.filter(x => x.source === source).length === 1), 'every copy source must have exactly one status marker');
  return { items, statuses, originals };
}
export const manifest = root => scan(root).items.map(({ id, source, key, text, sha256 }) => ({ id, source, key, text, sha256 }));

/** ASCII brackets, letters, digits and underscore survive all eight requested cleaner settings. */
export function chunks(items) {
  const result = []; let chunk = '';
  for (const item of items) {
    const block = `${delimiter(item.id)}\n${item.text}\n\n`;
    insist(Buffer.byteLength(block) <= 8000, `item ${item.id} exceeds a batch`);
    if (Buffer.byteLength(chunk + block) > 8000) { result.push(chunk); chunk = ''; }
    chunk += block;
  }
  if (chunk) result.push(chunk);
  return result;
}
export function extract(root = ROOT, dir = DEFAULT_DIR) {
  const items = manifest(root);
  // Fail before directory creation or file replacement; do not echo contact data in errors.
  for (const item of items) insist(!item.text.includes('@'), `email address or domain in ${item.source}:${item.key}; use {supportEmail}`);
  const batches = chunks(items);
  fs.mkdirSync(dir, { recursive: true });
  insist(!fs.readdirSync(dir).some(n => /^cleaned-\d+\.txt$/.test(n)), 'cleaned files already exist; use a new batch directory');
  // Remove only obsolete generated input chunks, never Part B output.
  for (const name of fs.readdirSync(dir).filter(n => /^chunk-\d+\.txt$/.test(n))) fs.unlinkSync(path.join(dir, name));
  fs.writeFileSync(path.join(dir, 'to-clean.json'), JSON.stringify(items, null, 2) + '\n');
  batches.forEach((text, i) => fs.writeFileSync(path.join(dir, `chunk-${String(i + 1).padStart(2, '0')}.txt`), text));
  return { count: items.length, sources: Object.fromEntries(SOURCES.map(s => [s, items.filter(x => x.source === s).length])), chunks: batches.map((s, i) => ({ file: `chunk-${String(i + 1).padStart(2, '0')}.txt`, characters: [...s].length, bytes: Buffer.byteLength(s) })) };
}
function parseBatch(text, expected) {
  const matches = [...text.matchAll(/^\[DANDELIST_COPY (DL\d{4})\]\r?$/gm)];
  insist(matches.length === expected.length, 'missing, malformed or extra delimiter');
  insist(text.slice(0, matches[0]?.index).trim() === '', 'unexpected text before first delimiter');
  return matches.map((m, i) => {
    const item = expected[i];
    insist(m[1] === item.id, `wrong order or duplicate ID: expected ${item.id}, found ${m[1]}`);
    const cleaned = text.slice(m.index + m[0].length, matches[i + 1]?.index ?? text.length).trim();
    insist(cleaned.length > 0 && !cleaned.includes('[DANDELIST_COPY'), `empty text or damaged delimiter at ${item.id}`);
    insist(same(placeholders(cleaned), placeholders(item.text)), `placeholder mismatch at ${item.id}`);
    for (const mark of ['\u00b7', '\u203a']) insist([...cleaned].filter(c => c === mark).length === [...item.text].filter(c => c === mark).length, `lost punctuation ${mark} at ${item.id}`);
    return cleaned;
  });
}
function literal(entry, text) {
  if (!entry.variables.length) return JSON.stringify(text);
  // Escape literal template syntax; restore only the original, validated interpolation names.
  let result = text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$/g, '\\$').replace(/\r/g, '\\r');
  for (const variable of entry.variables) result = result.replace(`{${variable}}`, '${' + variable + '}');
  return '`' + result + '`';
}
/** Validate every batch, source revision, placeholder and status before the first filesystem mutation. */
export function apply(root = ROOT, dir = DEFAULT_DIR) {
  const current = scan(root), input = JSON.parse(read(dir, 'to-clean.json'));
  const expected = manifest(root);
  insist(same(input, expected), 'manifest is stale or altered; re-extract before cleaning');
  const batches = chunks(input), names = batches.map((_, i) => `cleaned-${String(i + 1).padStart(2, '0')}.txt`);
  insist(same(fs.readdirSync(dir).filter(n => /^cleaned-.*\.txt$/.test(n)).sort(), names), 'cleaned chunk files missing or unexpected');
  const cleaned = [];
  for (let i = 0, offset = 0; i < batches.length; i++) {
    const count = [...batches[i].matchAll(/^\[DANDELIST_COPY /gm)].length;
    cleaned.push(...parseBatch(read(dir, names[i]), input.slice(offset, offset + count)));
    offset += count;
  }
  const receipt = { version: 1, items: input.map((item, i) => ({ id: item.id, source: item.source, key: item.key, inputSha256: item.sha256, cleanedSha256: sha256(cleaned[i]) })) };
  const replacements = [...current.items.map((item, i) => ({ ...item, replacement: literal(item, cleaned[i]) })), ...current.statuses.map(item => ({ ...item, replacement: '"CLEANED"' }))];
  const outputs = new Map();
  for (const [source, content] of current.originals) {
    let next = content;
    for (const edit of replacements.filter(x => x.source === source).sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
    outputs.set(source, next);
  }
  outputs.set(RECEIPT, JSON.stringify(receipt, null, 2) + '\n');
  // Re-parse the proposed source files in memory before committing anything.
  for (const [source, text] of outputs) {
    if (source.endsWith('.json')) JSON.parse(text);
    else insist(!ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true).parseDiagnostics.length, `invalid proposed source: ${source}`);
  }
  const proposed = scan(root, outputs);
  insist(proposed.items.length === input.length && proposed.items.every((item, i) => item.id === input[i].id && item.source === input[i].source && item.key === input[i].key && item.text === cleaned[i]), 'proposed source does not preserve cleaned text verbatim');
  insist(proposed.statuses.every(x => x.text === 'CLEANED'), 'proposed statuses are incomplete');
  transaction(root, outputs);
  return { status: 'CLEANED', count: input.length };
}
function transaction(root, outputs) {
  const before = new Map();
  for (const source of outputs.keys()) {
    const target = path.join(root, source);
    insist(!fs.existsSync(target) || !fs.lstatSync(target).isSymbolicLink(), `write target is a link: ${source}`);
    before.set(source, fs.existsSync(target) ? fs.readFileSync(target) : null);
  }
  try { for (const [source, text] of outputs) fs.writeFileSync(path.join(root, source), text); }
  catch (error) {
    for (const [source, bytes] of before) if (bytes === null) { if (fs.existsSync(path.join(root, source))) fs.unlinkSync(path.join(root, source)); } else fs.writeFileSync(path.join(root, source), bytes);
    throw error;
  }
}
/** Each published source stays out of SOURCES and declares exactly one status, "PUBLISHED". */
export function published(root = ROOT) {
  return Object.entries(PUBLISHED).map(([source, name]) => {
    insist(!SOURCES.includes(source), `published source is in the cleaning manifest: ${source}`);
    const content = read(root, source), sf = ts.createSourceFile(source, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    insist(!sf.parseDiagnostics.length, `cannot parse ${source}`);
    const marks = sf.statements.filter(ts.isVariableStatement).flatMap(stmt => stmt.declarationList.declarations).filter(d => d.name.getText(sf) === name);
    insist(marks.length === 1, `published source needs exactly one ${name}: ${source}`);
    const value = marks[0].initializer && unbox(marks[0].initializer);
    insist(!!value && ts.isStringLiteral(value) && value.text === 'PUBLISHED', `${source}:${name} must be "PUBLISHED"`);
    return { source, status: 'PUBLISHED', sha256: sha256(content) };
  });
}
/** No receipt means UNCLEANED. Once any receipt exists, incomplete/stale receipts always fail. */
export function verify(root = ROOT) {
  const { items, statuses } = scan(root), target = path.join(root, RECEIPT);
  const receipt = fs.existsSync(target) ? JSON.parse(read(root, RECEIPT)) : { version: 1, items: [] };
  insist(receipt.version === 1 && Array.isArray(receipt.items), 'invalid receipt format');
  const cleaned = receipt.items.length > 0;
  insist(statuses.every(x => x.text === (cleaned ? 'CLEANED' : 'UNCLEANED')), 'status flipped before complete receipts or disagrees with receipts');
  if (cleaned) {
    insist(receipt.items.length === items.length, 'incomplete receipt coverage');
    items.forEach((item, i) => {
      const row = receipt.items[i];
      insist(row.id === item.id && row.source === item.source && row.key === item.key, `receipt identity/order mismatch at ${item.id}`);
      insist(/^[a-f0-9]{64}$/.test(row.inputSha256) && row.cleanedSha256 === item.sha256, `receipt hash mismatch at ${item.id} (${item.source}:${item.key}); re-clean required`);
    });
  }
  return { status: cleaned ? 'CLEANED' : 'UNCLEANED', count: items.length };
}
