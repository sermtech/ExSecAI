/**
 * The layer rule, as code, for the layer ratchet (test/layer-boundaries.test.js). One
 * definition of "which import may cross which boundary" so the guard and the baseline
 * writer cannot disagree.
 *
 * Layers, bottom first. A layer may import only the ones listed in ALLOWED:
 *   core        scripts/core                 -- nothing above it
 *   automation  scripts/automation           -- the graph engine, self-contained
 *   supervisor  scripts/supervisor(.js)      -- core, automation
 *   ralph       scripts/ralph                -- core, automation, supervisor
 *   terminal-host scripts/dashboard/terminal-host -- core
 *   server-lib  scripts/dashboard/server/lib -- core, automation, supervisor, terminal-host
 *   routes/<d>  scripts/dashboard/server/routes/<domain> -- server-lib and below, own domain only
 *   server      the rest of scripts/dashboard/server (index, channels, ws) -- all of the above
 *   client      scripts/dashboard/client     -- talks to the server over HTTP; its runtime may
 *               import a scripts/core module ONLY when a .d.ts ships beside it (the shared-module
 *               convention: endword, tts-engines, voice-routing, ...). Client tests are exempt,
 *               because drift tests import the server on purpose to compare against it.
 *   cli         every other file under scripts/ -- the top; may import anything
 *
 * Only RELATIVE imports are checked: a package import cannot cross a layer.
 *
 * Usage: node scripts/layer-scan.js [--json]      list every forbidden edge (exit 1 if any is
 *                                                  not in the baseline)
 *        node scripts/layer-scan.js --write-baseline   rewrite the baseline from the tree
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { exitOnHelp } from './core/cli-help.js';

export const BASELINE_PATH = 'test/fixtures/layer-baseline.json';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SERVER_SIDE = ['core', 'automation', 'supervisor', 'terminal-host', 'server-lib'];
const ALLOWED = {
  core: [],
  automation: [],
  supervisor: ['core', 'automation'],
  ralph: ['core', 'automation', 'supervisor'],
  'terminal-host': ['core'],
  'server-lib': ['core', 'automation', 'supervisor', 'terminal-host'],
  routes: ['core', 'automation', 'supervisor', 'server-lib'],
  server: [...SERVER_SIDE, 'routes'],
  client: [],
};

const PREFIXES = [
  ['client', 'scripts/dashboard/client/'],
  ['terminal-host', 'scripts/dashboard/terminal-host/'],
  ['server-lib', 'scripts/dashboard/server/lib/'],
  ['server', 'scripts/dashboard/server/'],
  ['automation', 'scripts/automation/'],
  ['supervisor', 'scripts/supervisor/'],
  ['ralph', 'scripts/ralph/'],
  ['core', 'scripts/core/'],
];

const EXTENSIONS = /\.(c|m)?[jt]sx?$/;
const SKIP_DIRS = new Set(['node_modules', 'dist']);

/** @param {string} rel repo-relative path, forward slashes */
export function layerOf(rel) {
  if (rel === 'scripts/supervisor.js') return 'supervisor';
  if (rel.startsWith('scripts/dashboard/server/routes/')) return `routes/${rel.split('/')[4]}`;
  for (const [layer, prefix] of PREFIXES) if (rel.startsWith(prefix)) return layer;
  return 'cli';
}

const isClientTest = (rel) => /\.test\.[jt]sx?$|\/__tests__\/|\/test\//.test(rel);

/**
 * @param {string} from repo-relative importer
 * @param {string} to repo-relative import target
 * @param {string} [root] repo root, for the client's .d.ts check
 */
export function isAllowed(from, to, root = REPO_ROOT) {
  const a = layerOf(from);
  const b = layerOf(to);
  if (a === b || a === 'cli') return true;
  if (a === 'client') {
    if (isClientTest(from)) return true;
    return b === 'core' && fs.existsSync(path.join(root, to.replace(EXTENSIONS, '.d.ts')));
  }
  const base = a.startsWith('routes/') ? 'routes' : a;
  const target = b.startsWith('routes/') ? 'routes' : b;
  // routes/<x> -> routes/<y> is sideways: refused even though both are "routes".
  if (base === 'routes' && target === 'routes') return false;
  return (ALLOWED[base] || []).includes(target);
}

/** Relative import specifiers in a source file (static, dynamic, require), query stripped. */
export function importsOf(src) {
  return ts.preProcessFile(src, true, true).importedFiles
    .map((f) => f.fileName.replace(/\?.*$/, ''))
    .filter((s) => s.startsWith('./') || s.startsWith('../'));
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXTENSIONS.test(e.name)) out.push(p);
  }
  return out;
}

/** Every forbidden edge in the tree, as sorted unique "importer -> target" strings. */
export function scanLayers(root = REPO_ROOT) {
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');
  const edges = new Set();
  for (const file of walk(path.join(root, 'scripts'), [])) {
    const from = rel(file);
    for (const spec of importsOf(fs.readFileSync(file, 'utf8'))) {
      const to = rel(path.resolve(path.dirname(file), spec));
      if (!isAllowed(from, to, root)) edges.add(`${from} -> ${to}`);
    }
  }
  return [...edges].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const USAGE = 'usage: node scripts/layer-scan.js [--json] [--write-baseline]';
  const args = process.argv.slice(2);
  exitOnHelp(USAGE, args);
  const unknown = args.filter((a) => a !== '--json' && a !== '--write-baseline');
  if (unknown.length) {
    process.stderr.write(`layer-scan: unknown option ${unknown[0]}\n${USAGE}\n`);
    process.exit(2);
  }
  const edges = scanLayers();
  const target = path.join(REPO_ROOT, BASELINE_PATH);
  if (args.includes('--write-baseline')) {
    fs.writeFileSync(target, `${JSON.stringify(edges, null, 2)}\n`);
    process.stderr.write(`layer-scan: baseline written, ${edges.length} edges\n`);
  } else {
    const baseline = new Set(fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : []);
    const fresh = edges.filter((e) => !baseline.has(e));
    process.stdout.write(args.includes('--json')
      ? `${JSON.stringify({ edges, new: fresh }, null, 2)}\n`
      : edges.map((e) => `${baseline.has(e) ? '  ' : '+ '}${e}\n`).join(''));
    if (fresh.length) process.exitCode = 1;
  }
}
