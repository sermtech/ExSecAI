/**
 * Counts legacy style patterns per file, for the design-system STYLE RATCHET
 * (src/lib/style-ratchet.test.ts, scripts/update-style-baseline.mjs). One
 * definition of "what counts" so the guard and the baseline writer cannot
 * disagree. Mirrors the server's sync-IO ratchet (repo scripts/sync-io-scan.js).
 *
 * WHY: docs/design/DESIGN-SYSTEM.md section 14 -- the design system replaces
 * these forms, but thousands of uses exist. Counting per file lets a count fall
 * and never rise, so new code is clean from day one without a big-bang rewrite.
 *
 * WHAT COUNTS. Only text inside string literals (quoted strings and the text
 * parts of template literals) is examined, after comments are removed -- class
 * lists and style values are always strings, so a comment or an identifier
 * never counts. A match must be a whole class token (not preceded by a word
 * character or '-'), so prose like "use text-white." does not count either.
 *   var-color  `text-[var(--text-secondary)]`, `bg-[--x]`, `border-(--x)` where
 *              the variable HAS a semantic alias in index.css `@theme inline`
 *              (read from the CSS, so a new alias is picked up automatically).
 *   text-px    `text-[13px]`, `text-[10.5px]`.
 *   z-raw      `z-[N]`, `-z-[N]` and the numeric `z-10`..`z-50`.
 *   hex        `#rgb[a]` / `#rrggbb[aa]`. In every file inside a Tailwind
 *              bracket (`bg-[#111]`, `shadow-[0_0_4px_#fff]`); in .tsx also as
 *              a bare value (`'#1a1a1a'`, `'1px solid #333'`, `fill="#fff"`).
 *              Not `url(#id)`, not `&#123;`, not an href/id/to/htmlFor value.
 *   palette    Tailwind palette colours: `text-red-400`, `bg-green-500/10`,
 *              `text-white`, `bg-black/50`, `from-sky-500`, ... The token must
 *              end at whitespace, `!` or the string end, so prose like
 *              "use text-white." does not count.
 *
 * KNOWN LIMIT: JSX text is not parsed. An apostrophe in JSX text ("Don't")
 * reads as a string opener until the end of that line, so counts on such a line
 * can be off by the tokens on it. A comment opener glued to a word
 * (`MEMORY/*.md`) is treated as text for the same reason. The counter is
 * deterministic, so the ratchet (old count vs new count, same counter) is
 * unaffected. Checked 2026-10-20 against a naive whole-file regex: every
 * remaining difference was a match inside a real comment.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_PATH = path.join(CLIENT_ROOT, 'scripts', 'style-baseline.json');
export const CATEGORIES = ['var-color', 'text-px', 'z-raw', 'hex', 'palette'];

// Utilities that take a colour. Shared by var-color and palette.
const COLOR_PREFIX = 'text|bg|border(?:-[trblxyse])?|ring(?:-offset)?|divide|outline|fill|stroke|placeholder|caret|accent|decoration|from|via|to|shadow';
const PALETTE_NAMES = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const B = '(?<![\\w-])'; // start of a class token
const HEX = '#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\\w-])';

const VAR_COLOR_RE = new RegExp(`${B}(?:${COLOR_PREFIX})-(?:\\[var\\((--[a-z0-9-]+)\\)\\]|\\[(--[a-z0-9-]+)\\]|\\((--[a-z0-9-]+)\\))`, 'g');
const TEXT_PX_RE = new RegExp(`${B}text-\\[\\d+(?:\\.\\d+)?px\\]`, 'g');
const Z_RAW_RE = new RegExp(`${B}-?z-(?:\\[-?\\d+\\]|[1-5]0(?![\\w.-]))`, 'g');
const PALETTE_RE = new RegExp(`${B}(?:${COLOR_PREFIX})-(?:(?:${PALETTE_NAMES})-(?:50|[1-9]00|950)|white|black)(?:\\/(?:[\\d.]+|\\[[^\\]\\s]+\\]))?(?=$|[\\s!])`, 'g');
// Inside a Tailwind arbitrary value: `[#fff]`, `[0_0_4px_#fff]`.
const HEX_BRACKET_RE = new RegExp(`(?<=[[_])${HEX}`, 'g');
// Any CSS-value position: string start, space, '[', '(', ',', ':', '_'.
const HEX_VALUE_RE = new RegExp(`(?<=^|[\\s[(,:_])(?<!url\\()${HEX}`, 'g');
// A string that is the value of one of these attributes is a link or an id.
const ID_ATTR_RE = /\b(?:href|id|to|htmlFor)\s*=\s*\{?\s*$/;

/**
 * The design vocabulary, read from index.css: variable -> semantic utility
 * suffix (`--text-secondary` -> `fg-2`), plus the type ramp and the layers for
 * the guidance messages.
 * @param {string} [cssText]
 */
export function loadVocabulary(cssText = fs.readFileSync(path.join(CLIENT_ROOT, 'src', 'index.css'), 'utf8')) {
  const inline = cssBlock(cssText, '@theme inline');
  const aliases = new Map();
  for (const m of inline.matchAll(/--color-([a-z0-9-]+)\s*:\s*var\((--[a-z0-9-]+)\)\s*;/g)) aliases.set(m[2], m[1]);
  if (aliases.size === 0) throw new Error('index.css @theme inline declares no --color-* aliases');
  const theme = cssBlock(cssText, '@theme {');
  const textSteps = [...theme.matchAll(/--text-([a-z]+)\s*:\s*([\d.]+px)\s*;/g)].map(m => `text-${m[1]} (${m[2]})`);
  const layers = [...cssText.matchAll(/@utility\s+(z-[a-z]+)\s*\{\s*z-index:\s*(\d+)/g)].map(m => `${m[1]} (${m[2]})`);
  return { aliases, textSteps, layers };
}

function cssBlock(css, head) {
  const at = css.indexOf(head);
  if (at < 0) throw new Error(`index.css has no "${head}" block`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed "${head}" block`);
}

// A '/' after one of these opens a regex literal, not a division. '<' is left
// out: in TSX it is almost always a closing tag (`</div>`), never a regex.
const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '>', '~', '^']);

/**
 * Every string literal's text, comments removed. Template literals yield one
 * entry per text part; code inside `${...}` is lexed normally, so its strings
 * are entries too. `before` is the code just ahead of the string.
 * @param {string} src
 * @returns {{ text: string, before: string }[]}
 */
export function extractStrings(src) {
  const strings = [];
  let code = ''; // recent code, for `before`
  let i = 0;
  const n = src.length;
  const templateBraces = [];
  let braceDepth = 0;
  let lastSig = '';
  const emit = (text) => strings.push({ text, before: code.slice(-24) });

  const readQuoted = (quote) => {
    // A JS string cannot span lines; a JSX attribute string (after '=') can.
    const multiline = lastSig === '=';
    i++;
    const start = i;
    while (i < n && src[i] !== quote && (multiline || src[i] !== '\n')) i += src[i] === '\\' ? 2 : 1;
    emit(src.slice(start, i));
    if (i < n && src[i] === quote) i++;
    code += quote + quote;
  };
  // Positioned just after a backtick or the closing } of a ${...}.
  const readTemplateText = () => {
    const start = i;
    while (i < n) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { emit(src.slice(start, i)); i++; code += '`'; return; }
      if (src[i] === '$' && src[i + 1] === '{') {
        emit(src.slice(start, i));
        i += 2;
        code += '${';
        templateBraces.push(braceDepth);
        braceDepth = 0;
        return;
      }
      i++;
    }
    emit(src.slice(start, i));
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    // A comment opener glued to a word (`MEMORY/*.md`, `https://x` in JSX text)
    // is text, not a comment: one such opener used to swallow the rest of a file.
    const glued = i > 0 && /\w/.test(src[i - 1]);
    if (c === '/' && d === '/' && !glued && src[i - 1] !== ':') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*' && !glued) {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") { readQuoted(c); lastSig = c; continue; }
    if (c === '`') { i++; readTemplateText(); lastSig = '`'; continue; }
    if (c === '/' && (lastSig === '' || REGEX_PRECEDERS.has(lastSig))) {
      i++;
      let inClass = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) break;
        i++;
      }
      if (i < n && src[i] === '/') i++;
      code += '//';
      lastSig = '/';
      continue;
    }
    if (c === '{') braceDepth++;
    if (c === '}') {
      if (braceDepth === 0 && templateBraces.length > 0) {
        braceDepth = templateBraces.pop();
        i++;
        code += '}';
        readTemplateText();
        lastSig = '`';
        continue;
      }
      braceDepth--;
    }
    code += c;
    if (code.length > 256) code = code.slice(-64);
    i++;
    if (!/\s/.test(c)) lastSig = c;
  }
  return strings;
}

/**
 * Per-category counts for one source text.
 * @param {string} src
 * @param {{ tsx: boolean, aliases: Map<string, string> }} opts
 * @returns {Record<string, number>}
 */
export function countStyle(src, { tsx, aliases }) {
  const counts = Object.fromEntries(CATEGORIES.map(c => [c, 0]));
  for (const { text, before } of extractStrings(src)) {
    for (const m of text.matchAll(VAR_COLOR_RE)) if (aliases.has(m[1] || m[2] || m[3])) counts['var-color']++;
    counts['text-px'] += (text.match(TEXT_PX_RE) || []).length;
    counts['z-raw'] += (text.match(Z_RAW_RE) || []).length;
    counts.palette += (text.match(PALETTE_RE) || []).length;
    if (tsx && !ID_ATTR_RE.test(before)) counts.hex += (text.match(HEX_VALUE_RE) || []).length;
    else counts.hex += (text.match(HEX_BRACKET_RE) || []).length;
  }
  return counts;
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') yield* walk(full);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      yield full;
    }
  }
}

/**
 * { "src/<posix path>": { <category>: count } } for every file with at least
 * one hit; zero categories omitted; keys sorted.
 * @param {string} [clientRoot]
 */
export function scanStyle(clientRoot = CLIENT_ROOT) {
  const { aliases } = loadVocabulary(fs.readFileSync(path.join(clientRoot, 'src', 'index.css'), 'utf8'));
  const out = {};
  for (const file of walk(path.join(clientRoot, 'src'))) {
    const counts = countStyle(fs.readFileSync(file, 'utf8'), { tsx: file.endsWith('.tsx'), aliases });
    const nonzero = Object.fromEntries(Object.entries(counts).filter(([, v]) => v > 0));
    if (Object.keys(nonzero).length > 0) out[path.relative(clientRoot, file).split(path.sep).join('/')] = nonzero;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Sum per category across a scan or baseline. */
export function totals(scan) {
  const t = Object.fromEntries(CATEGORIES.map(c => [c, 0]));
  for (const counts of Object.values(scan)) for (const [c, v] of Object.entries(counts)) t[c] += v;
  return t;
}

/** Baseline file text: sorted keys, LF, trailing newline. */
export function serializeBaseline(scan) {
  return JSON.stringify(scan, null, 2) + '\n';
}
