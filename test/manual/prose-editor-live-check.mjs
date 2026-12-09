/**
 * LIVE check of prose mode -- markdown edited inside the rendered document.
 *
 * This is the one that cannot be faked in jsdom: CodeMirror's decorations only
 * exist once it has laid text out, so "the syntax is hidden except on the
 * caret's line" has to be measured in a real browser.
 *
 * It also proves the property the whole feature rests on: the bytes on disk
 * are the bytes that were there, plus exactly what was typed. It asserts that
 * against the FILE, not the DOM.
 *
 * Touches the REAL data root, so per the 2026-07-27 data-loss record it
 * creates uniquely-named files under TMP/ and deletes them in a finally block.
 * It never opens a file it did not create.
 *
 * Usage:  node test/manual/prose-editor-live-check.mjs [--headed] [--spawn]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const SPAWN = process.argv.includes('--spawn');
const PORT = Number(process.env.SMOKE_PORT || 3994);
const ORIGIN = SPAWN ? `http://127.0.0.1:${PORT}` : 'http://127.0.0.1:3001';

let child = null;
let dataRoot = null;
if (SPAWN) {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-prose-'));
  child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts/dashboard/server/index.js')], {
    cwd: CODE_ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 90000 && !up) {
    try { up = (await fetch(`${ORIGIN}/api/status`)).ok; } catch { /* not yet */ }
    if (!up) await new Promise(r => setTimeout(r, 500));
  }
  if (!up) { console.error('spawned server never came up'); process.exit(2); }
}

const stamp = Date.now().toString(36);
const LF_FILE = `TMP/_prose-lf-${stamp}.md`;
const CRLF_FILE = `TMP/_prose-crlf-${stamp}.md`;
const MIXED_FILE = `TMP/_prose-mixed-${stamp}.md`;

// Shaped like a real task file: frontmatter the supervisor parses, a heading,
// inline marks, and a checkbox list of the kind PRDs are made of.
const BODY_LF = '---\nStatus: Pending\nPriority: High\n---\n\n# Prose Heading\n\n'
  // The PRD story shape: lezer reads `[Priority: 1]` as a link, and hiding
  // its brackets would break the parser that reads them.
  + '### US-001: First story [Priority: 1]\n\n'
  + 'Some **bold** words and `code` here, and see [the docs](http://example.com).\n\n'
  // A bare URL is a URL node with no link around it: it IS the text.
  + '- https://bare.example/watch?v=1\n\n'
  + '- [ ] a task\n- [x] done already\n\n'
  // The toolbar's two constructs (2026-10-28): a highlight and a GitHub alert.
  + 'a ==marked phrase== here\n\n> [!WARNING]\n> careful\n\nlast line\n';
const BODY_CRLF = BODY_LF.replace(/\n/g, '\r\n');
const BODY_MIXED = 'first\r\nsecond\nthird\n';

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);
const readRaw = async (rel) =>
  (await (await api(`/api/files/content?path=${encodeURIComponent(rel)}`)).json()).content ?? '';

let browser = null;
const made = [];
try {
  check('dashboard is answering', (await api('/api/status')).ok, ORIGIN);

  for (const [rel, body] of [[LF_FILE, BODY_LF], [CRLF_FILE, BODY_CRLF], [MIXED_FILE, BODY_MIXED]]) {
    const mk = await (await api('/api/files/create', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: rel, type: 'file', content: body }),
    })).json();
    if (mk.ok) made.push(rel);
  }
  check('three throwaway fixtures created', made.length === 3, made.join(', '));
  check('the CRLF fixture really is CRLF on disk', (await readRaw(CRLF_FILE)).includes('\r\n'));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  const open = async (rel) => {
    await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(rel)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.cm-content, [data-testid="prose-editor"]', { timeout: 30000 })
      .catch(() => {});
    await page.waitForTimeout(1500);
  };

  /* ---------------- it opens in prose, and it renders ---------------- */
  await open(LF_FILE);
  check('a markdown file opens in prose, not in the raw editor',
    (await page.locator('.cm-content').count()) > 0
    && (await page.locator('.monaco-editor').count()) === 0);

  const h1 = page.locator('.cm-h1').first();
  check('a heading is styled as a heading', await h1.count() > 0);
  if (await h1.count()) {
    const size = await h1.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const body = await page.locator('.cm-content').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    check('and is actually bigger than body text', size > body * 1.3, `${size}px vs ${body}px`);
  }

  /* ---- brackets the app's own parser needs must stay visible ---- */
  // lezer parses any bracketed run as an optimistic Link, so `[Priority: 1]`
  // in a PRD heading had its brackets hidden -- while prd-parser.js requires
  // them literally and drops the story to priority 99 without them.
  const lineWith = (needle) => page.evaluate((n) => {
    const l = [...document.querySelectorAll('.cm-line')].find(x => x.textContent?.includes(n));
    return l ? l.textContent : null;
  }, needle);

  const bracketLine = await lineWith('US-001');
  check('a bare bracketed run keeps its brackets',
    !!bracketLine && bracketLine.includes('[Priority: 1]'), JSON.stringify(bracketLine));

  const linkLine = await lineWith('the docs');
  check('a genuine link still hides its markup',
    !!linkLine && !linkLine.includes('](') && !linkLine.includes('http'), JSON.stringify(linkLine));

  // lezer tags a bare URL as `URL` too, and blanket-hiding URLs left only the
  // `- ` of every bare link in a note (2026-10-28).
  const bareLine = await lineWith('bare.example');
  check('a bare URL stays visible off the caret line',
    !!bareLine && bareLine.includes('https://bare.example/watch?v=1'), JSON.stringify(bareLine));

  /* ---------------- frontmatter is metadata, not a heading ---------------- */
  // Markdown itself reads a frontmatter block as a setext H2 whose underline
  // is the closing fence, so without special handling every task file opens as
  // a giant heading with its closing --- hidden entirely.
  const fmLines = await page.locator('.cm-frontmatter').count();
  check('the frontmatter block is marked as metadata', fmLines === 4, `${fmLines} lines`);
  const fmSize = fmLines
    ? await page.locator('.cm-frontmatter').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))
    : 0;
  const bodySize = await page.locator('.cm-content').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  check('and is SMALLER than body text, not a heading', fmSize > 0 && fmSize < bodySize,
    `${fmSize}px vs ${bodySize}px`);
  check('its closing fence is still visible',
    await page.evaluate(() => [...document.querySelectorAll('.cm-frontmatter')]
      .filter(l => l.textContent?.trim() === '---').length) === 2);

  /* ---------------- task checkboxes are real controls ---------------- */
  const boxes = page.locator('.cm-task-checkbox');
  check('task markers render as real checkboxes', await boxes.count() === 2, `${await boxes.count()}`);
  check('and reflect their state',
    (await boxes.nth(0).isChecked()) === false && (await boxes.nth(1).isChecked()) === true);

  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_prose-mode.png') });

  await boxes.nth(0).click();
  await page.waitForTimeout(3500);   // let the 2s auto-save land
  const afterTick = await readRaw(LF_FILE);
  check('clicking one ticks it ON DISK', afterTick.includes('- [x] a task'),
    (afterTick.split(/\r?\n/).find(l => l.includes('a task')) || '').trim());
  check('and changes nothing else',
    afterTick.replace('- [x] a task', '- [ ] a task') === BODY_LF);


  /* ------- the point of the whole thing: syntax hides off the caret ------- */
  const hashVisible = async () => page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')]
      .find(l => l.textContent?.includes('Prose Heading'));
    return line ? line.textContent.trimStart().startsWith('#') : null;
  });

  await page.locator('.cm-content').click();
  // Put the caret on the LAST line, away from the heading.
  await page.evaluate(() => {
    const lines = [...document.querySelectorAll('.cm-line')];
    const last = lines[lines.length - 1];
    last.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(500);
  check('the heading hash is HIDDEN when the caret is elsewhere', (await hashVisible()) === false);

  // CodeMirror's defaults are its LIGHT ones (black caret, lavender selection)
  // unless the theme overrides them -- invisible on every dark theme.
  const caret = await page.evaluate(() => ({
    caret: getComputedStyle(document.querySelector('.cm-cursor')).borderLeftColor,
    text: getComputedStyle(document.querySelector('.cm-content')).color,
  }));
  check('the caret is drawn in the theme text color', caret.caret === caret.text, JSON.stringify(caret));
  // Upward: the document ends with a newline, so the caret sits on an empty
  // last line and Shift+Home there would select nothing.
  await page.keyboard.press('Shift+ArrowUp');
  await page.waitForTimeout(300);
  const selBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.cm-selectionBackground')).backgroundColor);
  check('the selection is not the CodeMirror light default', selBg !== 'rgb(215, 212, 240)', selBg);
  await page.keyboard.press('Control+End');

  // Click the heading line itself. Control+Home would land in the frontmatter,
  // which is a different line -- and the check would then correctly report the
  // hash as still hidden, blaming the app for the harness's own aim.
  await page.locator('.cm-line', { hasText: 'Prose Heading' }).first().click();
  await page.waitForTimeout(500);
  check('and REVEALED when the caret moves onto that line', (await hashVisible()) === true);

  /* ---------------- typing round-trips, LF preserved ---------------- */
  await page.keyboard.press('Control+End');
  await page.keyboard.type('EDITED-IN-PROSE');
  await page.waitForTimeout(3500);   // let the 2s auto-save land
  const afterLf = await readRaw(LF_FILE);
  check('what was typed reached disk', afterLf.includes('EDITED-IN-PROSE'));
  check('the untouched text is byte-identical',
    afterLf.replace('EDITED-IN-PROSE', '').replace('- [x] a task', '- [ ] a task') === BODY_LF,
    JSON.stringify(afterLf.slice(0, 40)));
  check('an LF file stays LF', !afterLf.includes('\r\n'));

  /* ------- the formatting toolbar (2026-10-28): highlight, callout, Bold ------- */
  const markedLine = await lineWith('marked phrase');
  check('a ==highlight== hides its equals signs off the caret line',
    !!markedLine && !markedLine.includes('=='), JSON.stringify(markedLine));
  check('a GitHub alert colors both of its lines', await page.locator('.cm-callout-warning').count() === 2);
  check('the formatting toolbar is there in prose mode',
    await page.getByRole('toolbar', { name: 'Formatting' }).count() === 1);

  // Select "last" on the "last line" line, then Bold from the toolbar.
  await page.locator('.cm-line', { hasText: 'last line' }).first().click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.getByRole('button', { name: /^Bold/ }).click();
  await page.waitForTimeout(3500);   // let the 2s auto-save land
  const afterBold = await readRaw(LF_FILE);
  check('Bold from the toolbar reached disk', afterBold.includes('**last** line'),
    (afterBold.split('\n').find(l => l.includes('last')) || '').trim());
  check('and changed nothing else', afterBold.replace('**last** line', 'last line') === afterLf);
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(3500);
  check('Ctrl+B takes it back out, byte for byte', (await readRaw(LF_FILE)) === afterLf);

  /* ------- THE ONE THAT MATTERS: a CRLF file stays CRLF ------- */
  await open(CRLF_FILE);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('EDITED-CRLF');
  await page.waitForTimeout(3500);
  const afterCrlf = await readRaw(CRLF_FILE);
  check('the CRLF file took the edit', afterCrlf.includes('EDITED-CRLF'));
  check('and EVERY line ending is still CRLF',
    !/(^|[^\r])\n/.test(afterCrlf),
    `${(afterCrlf.match(/\r\n/g) || []).length} CRLF, ${(afterCrlf.match(/(^|[^\r])\n/g) || []).length} bare LF`);
  check('with nothing else changed',
    afterCrlf.replace('EDITED-CRLF', '') === BODY_CRLF);

  /* ---- undo must never carry one document's text into another ---- */
  // Reported by review and confirmed against the code: an external content
  // swap used to be an ordinary undoable edit, so a caller that reuses ONE
  // editor instance across documents left Ctrl+Z able to revert the buffer to
  // the PREVIOUS document while the UI still named the new one -- and the next
  // save wrote it there.
  //
  // It has to be driven on the MEMORY page. /files keys its editor by path, so
  // switching there remounts and the bug is unreachable; MemoryFilesView
  // switches tabs IN PLACE with no key, which is the vulnerable shape. An
  // earlier version of this check used page.goto between two files and passed
  // with BOTH fixes mutated out -- a full page load remounts everything, so it
  // was proving nothing at all.
  // The memory route only writes files on its own allowlist, so the fixtures
  // are placed straight into the throwaway root's MEMORY/ directory. That is
  // only safe because we own that directory, which is why this check runs
  // under --spawn only and is skipped against a real dashboard.
  const memA = 'core.md';
  const memB = 'SOUL.md';
  let reachable = false;
  let tabA, tabB;
  if (SPAWN && dataRoot) {
    fs.mkdirSync(path.join(dataRoot, 'MEMORY'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'MEMORY', memA), '# AAA document\n\nalpha text\n');
    fs.writeFileSync(path.join(dataRoot, 'MEMORY', memB), '# BBB document\n\nbeta text\n');

    await page.goto(`${ORIGIN}/memory`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    tabA = page.getByRole('button', { name: new RegExp(memA) }).first();
    tabB = page.getByRole('button', { name: new RegExp(memB) }).first();
    reachable = (await tabA.count()) > 0 && (await tabB.count()) > 0;
    check('the memory page offers both probe files as tabs (instrument valid)', reachable);
  } else {
    console.log('  SKIPPED the in-place undo check: needs --spawn (it seeds MEMORY/ directly)');
  }

  if (reachable && tabA && tabB) {
    await tabA.click();
    await page.waitForSelector('.cm-content', { timeout: 30000 });
    await page.waitForTimeout(800);
    await tabB.click();                     // in-place document swap
    await page.waitForTimeout(1200);
    await page.locator('.cm-content').click();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(600);
    const shown = await page.evaluate(() => document.querySelector('.cm-content')?.textContent ?? '');
    check('undo cannot pull the other document into this one',
      !shown.includes('AAA document'), shown.slice(0, 60).replace(/\n/g, ' '));
  }

  /* ---------------- a mixed file is refused, and says so ---------------- */
  await open(MIXED_FILE);
  check('a mixed-ending file opens in the raw editor instead',
    (await page.locator('.monaco-editor').count()) > 0
    && (await page.locator('.cm-content').count()) === 0);
  check('and says why', await page.getByRole('status')
    .filter({ hasText: /mixes line endings/i }).count() > 0);
  check('leaving it untouched on disk', (await readRaw(MIXED_FILE)) === BODY_MIXED);

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_prose-editor-live.png') });
} catch (err) {
  check('check completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (!SPAWN) {
    for (const rel of made) {
      const del = await api(`/api/files?path=${encodeURIComponent(rel)}`, { method: 'DELETE' })
        .then(r => r.ok).catch(() => false);
      if (!del) { console.log(`  DELETE ${rel} BY HAND.`); failed++; }
    }
    console.log(`\n  cleanup: removed ${made.length} fixture(s)`);
  }
  if (child) try { child.kill(); } catch { /* gone */ }
  if (dataRoot) try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked */ }
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
