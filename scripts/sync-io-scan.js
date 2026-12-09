/**
 * Counts synchronous fs / child_process calls per file, for the sync-IO ratchet
 * (test/no-new-sync-io.test.js, scripts/update-sync-io-baseline.js). One
 * definition of "what counts" so the guard and the baseline writer cannot
 * disagree.
 *
 * WHY: the dashboard's single main thread freezes on a synchronous filesystem
 * or process call; each stall fixed so far was found by the stall log AFTER it
 * hurt. Counting per file turns "do not add another" into a red test.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SCAN_ROOTS = ['scripts/dashboard/server', 'scripts/core'];
export const BASELINE_PATH = 'test/fixtures/sync-io-baseline.json';

const SYNC_NAMES = [
  'readFileSync', 'writeFileSync', 'appendFileSync', 'existsSync', 'statSync', 'lstatSync',
  'readdirSync', 'realpathSync', 'mkdirSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'renameSync',
  'copyFileSync', 'openSync', 'closeSync', 'writeSync', 'readSync', 'fsyncSync', 'accessSync',
  'truncateSync', 'execSync', 'spawnSync', 'execFileSync',
];
// A call is the name followed by '(' -- as a method (fs.readFileSync(...)) or a
// bare imported name. A bare import without a call does not count.
const CALL_RE = new RegExp(`\\b(?:${SYNC_NAMES.join('|')})\\s*\\(`, 'g');

const EXTENSIONS = new Set(['.js', '.mjs', '.ts']);
const SKIP_DIRS = new Set(['node_modules', 'test', 'tests', '__tests__']);

// A '/' after one of these characters (or at the start) opens a regex literal,
// not a division; without this a regex holding '//' would read as a comment.
const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

/**
 * Source with comments and string / template / regex contents blanked, so prose
 * (a comment, a prompt string, a doc example) never counts as a call. Code
 * inside a template's ${...} is kept.
 * @param {string} src
 */
export function stripNonCode(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  const templateBraces = []; // brace depth saved per open ${ inside a template
  let braceDepth = 0;
  let lastSig = '';

  const skipQuoted = (quote) => {
    out += quote;
    i++;
    while (i < n && src[i] !== quote && src[i] !== '\n') {
      i += src[i] === '\\' ? 2 : 1;
    }
    if (i < n && src[i] === quote) { out += quote; i++; }
  };
  // Positioned just after a backtick or the closing } of a ${...}.
  const skipTemplateText = () => {
    while (i < n) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { out += '`'; i++; return; }
      if (src[i] === '$' && src[i + 1] === '{') {
        out += '${';
        i += 2;
        templateBraces.push(braceDepth);
        braceDepth = 0;
        return;
      }
      if (src[i] === '\n') out += '\n';
      i++;
    }
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") { skipQuoted(c); lastSig = c; continue; }
    if (c === '`') { out += '`'; i++; skipTemplateText(); lastSig = '`'; continue; }
    if (c === '/' && (lastSig === '' || REGEX_PRECEDERS.has(lastSig))) {
      out += '/';
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) break;
        i++;
      }
      if (i < n && src[i] === '/') { out += '/'; i++; }
      lastSig = '/';
      continue;
    }
    if (c === '{') braceDepth++;
    if (c === '}') {
      if (braceDepth === 0 && templateBraces.length > 0) {
        braceDepth = templateBraces.pop();
        out += '}';
        i++;
        skipTemplateText();
        lastSig = '`';
        continue;
      }
      braceDepth--;
    }
    out += c;
    i++;
    if (!/\s/.test(c)) lastSig = c;
  }
  return out;
}

/** Number of synchronous fs / child_process calls in a source text. */
export function countSyncCalls(src) {
  return (stripNonCode(src).match(CALL_RE) || []).length;
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full);
    } else if (EXTENSIONS.has(path.extname(entry.name)) && !/\.test\./.test(entry.name)) {
      yield full;
    }
  }
}

/**
 * { "<repo-relative posix path>": count } for every scanned file with at least
 * one call, keys sorted.
 * @param {string} repoRoot
 */
export function scanSyncIo(repoRoot) {
  const counts = {};
  for (const rel of SCAN_ROOTS) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) throw new Error(`sync-io scan root missing: ${abs}`);
    for (const file of walk(abs)) {
      const count = countSyncCalls(fs.readFileSync(file, 'utf8'));
      if (count > 0) counts[path.relative(repoRoot, file).split(path.sep).join('/')] = count;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Baseline file text: sorted keys, LF, trailing newline. */
export function serializeBaseline(counts) {
  return JSON.stringify(counts, null, 2) + '\n';
}
