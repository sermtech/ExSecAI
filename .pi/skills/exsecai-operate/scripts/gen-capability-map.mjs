#!/usr/bin/env node
/*
 * gen-capability-map.mjs - generate references/capability-map.md for exsecai-operate.
 *
 * STATIC generator (the dashboard server calls server.listen() at import, so it
 * cannot be introspected at runtime without starting it). It reads the code:
 *   1. scripts/dashboard/server/index.js       -> mount prefixes (app.use + imports)
 *   2. scripts/dashboard/server/routes/**.js   -> every route: METHOD, path, label
 *      (label from withErrorHandler('<label>', ...) OR from a LOCAL wrapper that
 *      forwards its first argument to withErrorHandler; see below)
 *   3. scripts/dashboard/client/src/lib/api/*.ts -> typed client signatures
 *      (intent-named fn, request body fields, response type) for the "how to call"
 *
 * Extraction is regex-based on purpose: self-contained (plain `node`, no deps).
 *
 * TWO MODES:
 *   node gen-capability-map.mjs            write references/capability-map.md
 *   node gen-capability-map.mjs --check    regenerate in memory, diff against the
 *                                          committed file, print the differences,
 *                                          exit 1 if they disagree (writes nothing)
 * --check is the drift gate. The map was 45 endpoints and 14 days stale before it
 * existed; run it in any pre-commit / CI check that touches the server routes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts -> exsecai-operate -> skills -> .pi -> <repo root>
const ROOT = path.resolve(__dirname, '../../../../');
const SERVER = path.join(ROOT, 'scripts/dashboard/server');
const ROUTES_DIR = path.join(SERVER, 'routes');
const INDEX_JS = path.join(SERVER, 'index.js');
const CLIENT_API = path.join(ROOT, 'scripts/dashboard/client/src/lib/api');
const OUT = path.resolve(__dirname, '../references/capability-map.md');

const CHECK = process.argv.includes('--check');

function read(f) { return fs.readFileSync(f, 'utf8'); }

/*
 * DECLARATION-BOUNDED REGIONS. Split `src` at every match of `re`: each region
 * runs from its own match to the START of the next one, and the last runs to
 * end of file.
 *
 * Both scans below need this bound, and each shipped a bug without it: a
 * `[\s\S]*?` search started at a declaration does not stop at that
 * declaration's end, so it silently reports data belonging to a LATER one.
 * Bounding the search is what makes "no match in THIS declaration" possible,
 * which is the answer both scans actually need. The incident each one shipped
 * is recorded at its call site.
 */
function regions(src, re) {
  const all = [...src.matchAll(re)];
  return all.map((match, i) => ({
    match,
    text: src.slice(match.index, i + 1 < all.length ? all[i + 1].index : src.length),
  }));
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.js') && !e.name.endsWith('.test.js')) out.push(p);
  }
  return out;
}

// --- 1. index.js: identifier -> route file, and identifier -> mount prefix ---
const indexSrc = read(INDEX_JS);

// imports: `import x from './routes/a/b.js'` OR `import x, { y } from '...'` OR `import { y } from '...'`
const identToFile = {};
// [^\n;]*? keeps each match within ONE import statement (imports are single-line
// here) - a greedy/multiline pattern would pair the first `import` with a distant
// `from './routes/...'` and swallow the real router identifiers.
for (const m of indexSrc.matchAll(/import\s+([^\n;]*?)\s+from\s+'(\.\/routes\/[^']+)'/g)) {
  const clause = m[1];
  const rel = m[2];
  const file = path.join(SERVER, rel);
  const def = clause.match(/^\s*([A-Za-z_$][\w$]*)/);
  if (def && !clause.trimStart().startsWith('{')) identToFile[def[1]] = file;
  const named = clause.match(/\{([^}]*)\}/);
  if (named) for (const n of named[1].split(',')) {
    const id = n.trim().split(/\s+as\s+/).pop().trim();
    if (id) identToFile[id] = file;
  }
}

// mounts: `app.use('/prefix', identifier(...))` -> capture prefix + leading identifier
const fileToPrefix = new Map(); // file -> prefix (first wins)
const extraMounts = [];         // {prefix, ident} we couldn't map to a file
for (const m of indexSrc.matchAll(/app\.use\(\s*'([^']+)'\s*,\s*([A-Za-z_$][\w$]*)/g)) {
  const [, prefix, ident] = m;
  const file = identToFile[ident];
  if (file) { if (!fileToPrefix.has(file)) fileToPrefix.set(file, prefix); }
  else extraMounts.push({ prefix, ident });
}

// inline app routes declared directly in index.js: `app.get('/api/status', ...)`
const inlineRoutes = [];
for (const m of indexSrc.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
  inlineRoutes.push({ method: m[1].toUpperCase(), path: m[2], label: '', domain: '(inline)' });
}

// --- 2. route files: extract METHOD, subpath, label ---
function joinPath(prefix, sub) {
  if (!sub || sub === '/') return prefix;
  return prefix.replace(/\/$/, '') + (sub.startsWith('/') ? sub : '/' + sub);
}

const ROUTE_START = /router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;

/*
 * LOCAL WRAPPERS. Three route files (councils.js, captures.js, threads.js) do not
 * call withErrorHandler at the route; they define a helper that forwards its first
 * argument to it:
 *     const handle  = (action, fn) => withErrorHandler(action, async (req,res)=>{...})
 *     function withCapture(action, fn) { return withErrorHandler(action, ...) }
 * 38 routes carry a perfectly good authored label through one of those. Missing them
 * reports 120 unlabelled routes when the true figure is 82, and 38 documented
 * endpoints show a bare dash. So: find the wrapper NAMES per file (the giveaway is
 * that the first argument passed to withErrorHandler is an identifier, not a string
 * literal) and accept a label from any of them.
 */
function localWrapperNames(src) {
  const names = new Set();
  const re = /(?:const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>|function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{)[\s\S]{0,240}?withErrorHandler\(\s*([A-Za-z_$][\w$]*)\s*,/g;
  for (const m of src.matchAll(re)) {
    const name = m[1] || m[2];
    if (name && name !== 'withErrorHandler') names.add(name);
  }
  return [...names];
}

/*
 * DERIVED LABELS. Many routes carry no authored label at all -- 82 of 399 the day
 * this was written, and the generated header prints the live count, so trust that
 * rather than any number repeated here. Rather than edit every one of those route
 * files (which would change their error paths for a documentation benefit), infer
 * a label from METHOD + path in the same house vocabulary the labelled ones use,
 * and MARK IT `_(derived)_` so a reader never mistakes a guess for an authored name.
 *
 * Rules, in order:
 *   trailing /start /stop /run /stream /download   -> that verb + noun
 *   POST with a trailing singular static segment   -> that segment as the verb
 *   GET  ending in /:param                         -> "get <noun>"
 *   GET  ending in a plural segment (or the bare
 *        collection root)                          -> "list <nouns>"
 *   GET  ending in a singular segment              -> "read <noun>"
 *   POST -> "create"   PUT/PATCH -> "update"   DELETE -> "delete"
 * The noun is the mount prefix's own segments plus the distinguishing static
 * segments of the sub-path, de-duplicated (last occurrence wins) and singularised.
 */
const PATH_VERBS = new Set(['start', 'stop', 'run', 'stream', 'download']);

function words(seg) { return seg.replace(/[-_]+/g, ' '); }

// A trailing `s` is not proof of a plural. `status` -> `statu` and `tts` -> `tt`
// both shipped before these two guards: `us$` covers status/focus/corpus, and the
// length guard covers acronym path segments (tts, dl, kb, api).
function isAcronym(w) { return w.length <= 3; }
function singular(w) {
  if (isAcronym(w) || /us$/.test(w)) return w;
  if (/[^aeiou]ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (/ss$/.test(w)) return w;
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}
function plural(w) {
  if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + 'ies';
  if (/(s|x|z|ch|sh)$/.test(w)) return w + 'es';
  return w + 's';
}
function isPluralSeg(seg) {
  return /s$/.test(seg) && !/ss$/.test(seg) && !/us$/.test(seg) && !isAcronym(seg);
}

function deriveLabel(method, fullPath, prefix) {
  const sub = fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath;
  const segs = sub.split('/').filter(Boolean);

  let verb = null;
  const last = segs[segs.length - 1];
  if (last && PATH_VERBS.has(last)) { verb = last; segs.pop(); }

  const endsWithParam = segs.length > 0 && segs[segs.length - 1].startsWith(':');
  const statics = segs.filter(s => !s.startsWith(':'));
  const lastStatic = statics[statics.length - 1];

  if (!verb) {
    if (method === 'GET') {
      if (endsWithParam) verb = 'get';
      else if (!lastStatic || isPluralSeg(lastStatic)) verb = 'list';
      else verb = 'read';
    } else if (method === 'POST') {
      // A POST to a singular trailing segment is an ACTION, not a creation:
      // /captures/:id/organize is "organize capture", not "create organize".
      if (lastStatic && !isPluralSeg(lastStatic) && !endsWithParam) {
        verb = words(statics.pop());
      } else verb = 'create';
    } else if (method === 'PUT' || method === 'PATCH') verb = 'update';
    else verb = 'delete';
  }

  const prefixSegs = prefix.split('/').filter(s => s && s !== 'api' && !s.startsWith(':'));
  const parts = [...prefixSegs, ...statics].map(words);

  // De-duplicate on the singular form, LAST occurrence wins, order preserved:
  // /api/calendars/google/:account/calendars -> "google calendar", not
  // "calendar google calendar".
  const seen = new Set();
  const nouns = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const s = singular(parts[i]);
    if (seen.has(s)) continue;
    seen.add(s);
    nouns.unshift(s);
  }
  if (verb === 'list' && nouns.length) nouns[nouns.length - 1] = plural(nouns[nouns.length - 1]);

  return (verb + ' ' + nouns.join(' ')).trim();
}

const byDomain = new Map(); // prefix -> [{method, path, label, derived, file}]
let routeCount = 0;
let authoredCount = 0;
let derivedCount = 0;
for (const file of walk(ROUTES_DIR)) {
  const prefix = fileToPrefix.get(file);
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (!prefix) continue; // file not mounted (helper-only) - skip
  const src = read(file);

  const wrappers = ['withErrorHandler', ...localWrapperNames(src)];
  const labelRe = new RegExp('\\b(?:' + wrappers.join('|') + ")\\(\\s*['\"]([^'\"]+)['\"]");

  // Bounded to this route's own region, so a label is read from the route it
  // belongs to even when middleware sits in between
  // (`router.put(path, raw({...}), withCapture('append capture chunk', ...))`).
  const seen = new Set();
  for (const { match, text: region } of regions(src, ROUTE_START)) {
    const method = match[1].toUpperCase();
    const full = joinPath(prefix, match[2]);
    const key = method + ' ' + full;
    if (seen.has(key)) continue;
    seen.add(key);

    const hit = region.match(labelRe);
    const authored = hit ? hit[1] : '';
    const label = authored || deriveLabel(method, full, prefix);
    if (authored) authoredCount++; else derivedCount++;

    if (!byDomain.has(prefix)) byDomain.set(prefix, []);
    byDomain.get(prefix).push({ method, path: full, label, derived: !authored, file: rel });
    routeCount++;
  }
}

// --- 3. client lib/api/*.ts: typed intent-named signatures ---
const CLIENT_DECL = /export\s+const\s+([A-Za-z0-9_]+)\s*=\s*\(([\s\S]*?)\)\s*=>/g;

const clientApi = {}; // file -> [{name, params, resp, method}]
let clientCount = 0;
if (fs.existsSync(CLIENT_API)) {
  for (const f of fs.readdirSync(CLIENT_API).filter(n => n.endsWith('.ts') && n !== 'base.ts')) {
    const src = read(path.join(CLIENT_API, f));
    const sigs = [];

    // Local verb helpers, e.g. `const post = <T>(url, body) =>
    // fetchJSON<T>(url, { method: 'POST', ... })`. Resolved from the file
    // rather than assumed from the name, so a helper that lies is caught.
    const helperMethod = {};
    for (const h of src.matchAll(/const\s+([A-Za-z0-9_]+)\s*=\s*<[^>]*>?\s*\([^)]*\)\s*=>[^;]*?method:\s*'(\w+)'/g)) {
      helperMethod[h[1]] = h[2].toUpperCase();
    }

    // ONE DECLARATION AT A TIME. This used to be a single greedy regex
    // requiring `fetchJSON<...>` in the body, and `[\s\S]*?` happily ran PAST
    // the end of a helper-based function to find one in a LATER declaration --
    // so the name of one function was paired with the method and response type
    // of another, and everything in between was swallowed. That is how the map
    // came to say `startCouncil(id) [DELETE]`: startCouncil uses the `post`
    // helper, so the scan continued into an unrelated schedule delete. An agent
    // reading it would issue a DELETE while trying to start a council.
    for (const { match, text: body } of regions(src, CLIENT_DECL)) {
      const [, name, params] = match;

      // The call this declaration actually makes: fetchJSON<R>(...) directly,
      // or a verb helper such as post<R>(...).
      const call = body.match(/(?:fetchJSON|([A-Za-z0-9_]+))<([^>]+)>\s*\(/);
      if (!call) continue;
      const [, helper, resp] = call;

      const inline = body.match(/method:\s*'(\w+)'/);
      const method = inline
        ? inline[1].toUpperCase()
        : (helper && helperMethod[helper]) || 'GET';

      sigs.push({
        name,
        params: params.replace(/\s+/g, ' ').trim(),
        resp: resp.replace(/\s+/g, ' ').trim(),
        method,
      });
      clientCount++;
    }
    if (sigs.length) clientApi[f] = sigs;
  }
}

// --- emit markdown ---
const L = [];
L.push('# ExSecAI API capability map (GENERATED)');
L.push('');
L.push('> Generated by `scripts/gen-capability-map.mjs` from the server routes + client API.');
L.push('> STATIC: accurate at generation time; **regenerate after changing routes** or it drifts:');
L.push('> `node .pi/skills/exsecai-operate/scripts/gen-capability-map.mjs`');
L.push('> Gate: `node .pi/skills/exsecai-operate/scripts/gen-capability-map.mjs --check` exits');
L.push('> non-zero when this file no longer matches the code.');
L.push('');
L.push(`Base URL: \`http://127.0.0.1:3001\` (with DASHBOARD_PASS set, send the header x-exsecai-local-token from CONFIG/.local-token in the data root; see SKILL.md). ${routeCount} endpoints, ${clientCount} typed client calls.`);
L.push('');
L.push(`**Unlabelled routes: ${derivedCount}** of ${routeCount}. ${authoredCount} carry an authored`);
L.push('operation name (`withErrorHandler(\'<label>\', ...)`, directly or through a local');
L.push(`wrapper); the other ${derivedCount} have none, so their operation is INFERRED from METHOD +`);
L.push('path and marked `_(derived)_`. A derived label is a guess, not documentation.');
L.push('Add a real label at the route to retire one: this number should only ever go down.');
L.push('');
L.push('## Endpoints by domain (authoritative: server routes)');
L.push('');
for (const prefix of [...byDomain.keys()].sort()) {
  const rows = byDomain.get(prefix).sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  L.push(`### \`${prefix}\`  (${rows[0].file})`);
  L.push('');
  L.push('| METHOD | path | operation |');
  L.push('|---|---|---|');
  for (const r of rows) {
    L.push(`| ${r.method} | \`${r.path}\` | ${r.derived ? r.label + ' _(derived)_' : r.label} |`);
  }
  L.push('');
}
if (inlineRoutes.length) {
  L.push('### inline (declared directly in index.js)');
  L.push('');
  L.push('| METHOD | path |');
  L.push('|---|---|');
  for (const r of inlineRoutes) L.push(`| ${r.method} | \`${r.path}\` |`);
  L.push('');
}
if (extraMounts.length) {
  L.push('### other mounts (not auto-scanned - see file)');
  L.push('');
  for (const e of extraMounts) L.push(`- \`${e.prefix}\` <- \`${e.ident}\``);
  L.push('');
}

L.push('## Typed client calls (request/response shapes: `client/src/lib/api/*.ts`)');
L.push('');
L.push('The client layer is the source of truth for request bodies + response types.');
L.push('');
for (const f of Object.keys(clientApi).sort()) {
  L.push(`### \`lib/api/${f}\``);
  L.push('');
  for (const s of clientApi[f]) {
    const p = s.params ? s.params : '';
    // ASCII `->`, not a unicode arrow: this repo bans unicode in code and
    // documentation because it breaks on a Windows console, and 283 lines of
    // this generated file were quietly violating that.
    L.push(`- **${s.name}**(${p}) -> \`${s.resp}\`  _[${s.method}]_`);
  }
  L.push('');
}

const generated = L.join('\n') + '\n';
const relOut = path.relative(ROOT, OUT).replace(/\\/g, '/');
const summary = `${routeCount} endpoints across ${byDomain.size} domains, ${clientCount} client calls, `
  + `${authoredCount} authored labels, ${derivedCount} derived (unlabelled routes: ${derivedCount}).`;

// --- --check: diff against the committed file, never write ---
if (CHECK) {
  if (!fs.existsSync(OUT)) {
    console.error(`DRIFT: ${relOut} does not exist. Run the generator.`);
    process.exit(1);
  }
  const committed = read(OUT);
  if (committed === generated) {
    console.log(`OK: ${relOut} is up to date - ${summary}`);
    process.exit(0);
  }

  // Endpoint-level diff so the failure NAMES what changed, not just "files differ".
  const ROW = /^\|\s*(GET|POST|PUT|PATCH|DELETE)\s*\|\s*`([^`]+)`\s*\|\s*(.*?)\s*\|$/;
  function rows(text) {
    const m = new Map();
    for (const line of text.split('\n')) {
      const r = line.match(ROW);
      if (r) m.set(`${r[1]} ${r[2]}`, r[3]);
    }
    return m;
  }
  const was = rows(committed);
  const now = rows(generated);

  const added = [...now.keys()].filter(k => !was.has(k));
  const removed = [...was.keys()].filter(k => !now.has(k));
  const changed = [...now.keys()].filter(k => was.has(k) && was.get(k) !== now.get(k));

  const wasLines = committed.split('\n');
  const nowLines = generated.split('\n');
  let firstDiff = -1;
  for (let i = 0; i < Math.max(wasLines.length, nowLines.length); i++) {
    if (wasLines[i] !== nowLines[i]) { firstDiff = i + 1; break; }
  }

  console.error(`DRIFT: ${relOut} does not match the code.`);
  console.error(`  generated: ${summary}`);
  console.error(`  endpoint rows: committed ${was.size}, generated ${now.size}`);
  console.error(`  lines: committed ${wasLines.length}, generated ${nowLines.length}; first difference at line ${firstDiff}`);
  const MAX = 20;
  function show(kind, list, fmt) {
    if (!list.length) return;
    console.error(`  ${kind} (${list.length}):`);
    for (const k of list.slice(0, MAX)) console.error(`    ${fmt(k)}`);
    if (list.length > MAX) console.error(`    ... and ${list.length - MAX} more`);
  }
  show('MISSING from the committed map (in the code, not in the file)', added, k => `+ ${k}  |  ${now.get(k)}`);
  show('STALE in the committed map (in the file, not in the code)', removed, k => `- ${k}  |  ${was.get(k)}`);
  show('CHANGED operation label', changed, k => `~ ${k}  |  '${was.get(k)}' -> '${now.get(k)}'`);
  if (!added.length && !removed.length && !changed.length) {
    console.error('  no endpoint-row differences; the drift is in the header or the client-call section.');
    console.error(`    committed line ${firstDiff}: ${JSON.stringify(wasLines[firstDiff - 1])}`);
    console.error(`    generated line ${firstDiff}: ${JSON.stringify(nowLines[firstDiff - 1])}`);
  }
  console.error(`  fix: node .pi/skills/exsecai-operate/scripts/gen-capability-map.mjs`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, generated, 'utf8');
console.log(`Wrote ${relOut}: ${summary}`);
