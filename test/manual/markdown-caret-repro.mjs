/**
 * REPRODUCTION harness for the reported cursor jump while editing a markdown
 * file on the /files page.
 *
 * Boots the dashboard against a THROWAWAY data root (never the machine's --
 * see the 2026-07-27 data-loss record), seeds one markdown file through the
 * REAL /api/files/create route, opens /files in real Chrome, enters the
 * markdown editor, parks the caret mid-document, and types for ~30 seconds
 * while sampling Monaco's own getPosition() every 200 ms.
 *
 * A "jump" is any position change between two samples that the typing in
 * that window cannot account for -- i.e. the line changed, or the column
 * moved by something other than the characters typed.
 *
 * THE INSTRUMENT IS VALIDATED BEFORE IT IS TRUSTED: phase 2 deliberately
 * fires the exact edit shape @monaco-editor/react uses for a value-prop
 * resync (full-range executeEdits with forceMoveMarkers) and requires the
 * detector to catch it. A detector that cannot see a known jump proves
 * nothing about the absence of one.
 *
 * Usage:  node test/manual/markdown-caret-repro.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3991);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-caret-data-'));

const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts/dashboard/client/dist/index.html'))) {
  console.error('client/dist missing -- run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts/dashboard/server/index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d.toString(); });
child.stderr.on('data', d => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server never came up\n' + serverLog.slice(-2000));
}
function cleanup() {
  try { child.kill(); } catch { /* gone */ }
  try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked */ }
}

const REL = 'MEMORY/caret-repro.md';
const BODY = [
  '# Caret reproduction',
  '',
  'This paragraph is where the caret is parked. The harness types into the',
  'middle of it and watches whether anything moves the caret on its own.',
  '',
  '## Filler',
  '',
  ...Array.from({ length: 40 }, (_, i) => `- filler line ${i + 1} with enough text to make the document scroll`),
  '',
].join('\n');

let browser = null;
try {
  await waitForServer();

  const created = await (await fetch(`${ORIGIN}/api/files/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: REL, type: 'file', content: BODY }),
  })).json();
  check('markdown file seeded through the real route', created.ok === true, JSON.stringify(created).slice(0, 120));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  // Phase 1b deliberately has an external writer rewriting the file, so since
  // saves became conditional those auto-saves are CORRECTLY refused with 409 --
  // and Chrome logs every failed request as a console error. Only that exact
  // line is excused; a real application error still fails the check.
  const isExpected409 = (t) => /Failed to load resource/.test(t) && /status of 409/.test(t);
  page.on('console', m => {
    if (m.type() === 'error' && !isExpected409(m.text())) consoleErrors.push(m.text());
  });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  // Open the file straight from the URL -- FilesPage reads ?path=
  await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(REL)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);

  // Enter the raw editor (ToggleMarkdownEditor starts in preview).
  const editBtn = page.getByRole('button', { name: /^Source$/ }).first();
  const gotEdit = await editBtn.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
  check('markdown surface offers a Source control', gotEdit);
  if (gotEdit) await editBtn.click();

  // Monaco must actually be alive before anything below means anything.
  const monacoUp = await page.waitForFunction(
    () => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 },
  ).then(() => true).catch(() => false);
  check('Monaco editor instance is reachable', monacoUp);
  if (!monacoUp) throw new Error('no Monaco instance -- cannot measure a caret');

  // Install the sampler. It records every position sample plus every model
  // content change, so a jump can be attributed rather than guessed at.
  await page.evaluate(() => {
    const ed = window.monaco.editor.getEditors()[0];
    window.__caret = { samples: [], jumps: [], typed: 0 };
    ed.onDidChangeModelContent(() => { window.__caret.typed++; });
    let last = null;
    window.__caretTimer = setInterval(() => {
      const p = ed.getPosition();
      if (!p) return;
      const now = { line: p.lineNumber, col: p.column, t: Date.now(), typed: window.__caret.typed };
      window.__caret.samples.push(now);
      if (last) {
        const dTyped = now.typed - last.typed;
        const dCol = now.col - last.col;
        const lineMoved = now.line !== last.line;
        // Typing n characters on one line advances the column by exactly n.
        // Anything else is the editor moving the caret by itself.
        const unexplained = lineMoved || dCol !== dTyped;
        if (unexplained) {
          window.__caret.jumps.push({
            from: `${last.line}:${last.col}`, to: `${now.line}:${now.col}`,
            typedBetween: dTyped, t: now.t,
          });
        }
      }
      last = now;
    }, 200);
  });

  // Park the caret, let the sampler see it settle, THEN start counting.
  // Clearing before the setPosition made the harness report its own move as a
  // jump -- an instrument that accuses the app of what the harness just did.
  async function armAt(line, col) {
    await page.evaluate(([l, c]) => {
      const ed = window.monaco.editor.getEditors()[0];
      ed.focus();
      ed.setPosition({ lineNumber: l, column: c });
    }, [line, col]);
    await page.waitForTimeout(700);                       // let it settle
    await page.evaluate(() => { window.__caret.jumps.length = 0; });
  }

  // Type in bursts with a pause LONGER than the 2s debounce, otherwise every
  // keystroke resets the timer and the auto-save never fires at all -- which
  // is what the first version of this harness accidentally measured.
  async function burstType(char, seconds) {
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      for (let i = 0; i < 4; i++) {
        await page.keyboard.type(char, { delay: 0 });
        await page.waitForTimeout(120);
      }
      await page.waitForTimeout(2800);                    // auto-save fires here
    }
  }

  /* ---------------- phase 1: type for 30 s, watch for jumps ---------------- */
  await armAt(3, 20);
  console.log('\n  typing in bursts for 30s (each pause crosses the 2s auto-save)...');
  await burstType('x', 30);
  const phase1 = await page.evaluate(() => ({
    jumps: window.__caret.jumps.slice(), samples: window.__caret.samples.length,
  }));
  console.log(`  ${phase1.samples} samples taken`);
  for (const j of phase1.jumps.slice(0, 10)) {
    console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween} between)`);
  }
  check('phase 1: caret never moved on its own while typing for 30s',
    phase1.jumps.length === 0, `${phase1.jumps.length} unexplained move(s)`);

  const saved = await (await fetch(`${ORIGIN}/api/files/content?path=${encodeURIComponent(REL)}`)).json();
  check('phase 1: auto-save actually reached disk (so a save cycle really ran)',
    (saved.content || '').length > BODY.length,
    `${(saved.content || '').length} bytes on disk vs ${BODY.length} seeded`);

  /* ---- phase 1b: something else edits the file while you are typing ---- */
  // This is the realistic case on this box: agents write MEMORY/*.md and
  // TASKS/*.md while a human has the same file open.
  await armAt(3, 20);
  console.log('\n  typing for 24s while an external writer rewrites the file every 4s...');
  let extWrites = 0;
  const writer = setInterval(() => {
    extWrites++;
    fetch(`${ORIGIN}/api/files/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: REL, content: BODY + `\n<!-- agent write ${extWrites} -->\n` }),
    }).catch(() => {});
  }, 4000);
  await burstType('y', 24);
  clearInterval(writer);
  const phase1b = await page.evaluate(() => window.__caret.jumps.slice());
  for (const j of phase1b.slice(0, 8)) {
    console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween} between)`);
  }
  check('phase 1b: caret survived an external writer touching the file',
    phase1b.length === 0, `${phase1b.length} unexplained move(s), ${extWrites} external writes`);

  /* ---- phase 1c: blur and refocus the window (alt-tab) while editing ---- */
  await armAt(3, 20);
  console.log('\n  alt-tab cycles while mid-edit...');
  for (let i = 0; i < 3; i++) {
    await page.keyboard.type('z', { delay: 0 });
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(2500);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(1500);
  }
  const phase1c = await page.evaluate(() => window.__caret.jumps.slice());
  for (const j of phase1c.slice(0, 8)) {
    console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween} between)`);
  }
  check('phase 1c: caret survived blur/focus refetch cycles',
    phase1c.length === 0, `${phase1c.length} unexplained move(s)`);

  /* ------- phase 2: validate the instrument with a known-bad edit --------- */
  await armAt(3, 20);
  await page.evaluate(() => {
    // Exactly what @monaco-editor/react does when the value prop stops
    // matching the buffer: replace the whole model, forceMoveMarkers on.
    const ed = window.monaco.editor.getEditors()[0];
    ed.executeEdits('', [{
      range: ed.getModel().getFullModelRange(),
      text: ed.getValue(),
      forceMoveMarkers: true,
    }]);
  });
  await page.waitForTimeout(900);
  const phase2 = await page.evaluate(() => window.__caret.jumps.slice());
  if (phase2.length) console.log(`    detector saw: ${phase2[0].from} -> ${phase2[0].to}`);
  check('phase 2: the detector catches a known value-prop resync (instrument valid)',
    phase2.length > 0, `${phase2.length} move(s) seen`);

  /* ---- phase 3: a BIG markdown file, like the real ones on this box ---- */
  // ToggleMarkdownEditor keeps the preview pane mounted while you edit, so
  // react-markdown re-parses the whole document on every keystroke. Measure
  // what that costs on a file the size of this repo's real plans.
  const BIG_REL = 'MEMORY/caret-repro-big.md';
  const bigBody = Array.from({ length: 1600 }, (_, i) =>
    i % 8 === 0 ? `## Section ${i}` : `Line ${i} with **bold**, \`code\`, [a link](x) and enough prose to be realistic.`,
  ).join('\n');
  await fetch(`${ORIGIN}/api/files/create`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: BIG_REL, type: 'file', content: bigBody }),
  });
  console.log(`\n  reopening with a ${(bigBody.length / 1024).toFixed(0)} KB file...`);
  await page.goto(`${ORIGIN}/files?path=${encodeURIComponent(BIG_REL)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  const editBtn2 = page.getByRole('button', { name: /^Source$/ }).first();
  if (await editBtn2.waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) await editBtn2.click();
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 });

  await page.evaluate(() => {
    const ed = window.monaco.editor.getEditors()[0];
    window.__caret = { samples: [], jumps: [], typed: 0 };
    ed.onDidChangeModelContent(() => { window.__caret.typed++; });
    let last = null;
    window.__caretTimer = setInterval(() => {
      const p = ed.getPosition(); if (!p) return;
      const now = { line: p.lineNumber, col: p.column, t: Date.now(), typed: window.__caret.typed };
      window.__caret.samples.push(now);
      if (last) {
        const d = now.typed - last.typed;
        if (now.line !== last.line || now.col - last.col !== d) {
          window.__caret.jumps.push({ from: `${last.line}:${last.col}`, to: `${now.line}:${now.col}`, typedBetween: d });
        }
      }
      last = now;
    }, 200);
  });
  await armAt(400, 10);

  // Per-keystroke latency: how long until the character is actually in the model.
  const lat = [];
  for (let i = 0; i < 25; i++) {
    const t = Date.now();
    await page.keyboard.type('q', { delay: 0 });
    await page.waitForFunction(n => window.__caret.typed >= n, i + 1, { timeout: 15000 }).catch(() => {});
    lat.push(Date.now() - t);
    await page.waitForTimeout(60);
  }
  lat.sort((a, b) => a - b);
  const median = lat[Math.floor(lat.length / 2)];
  const worst = lat[lat.length - 1];
  console.log(`    keystroke latency: median ${median}ms, worst ${worst}ms`);
  check('phase 3: big file stays responsive (median keystroke under 80ms)',
    median < 80, `median ${median}ms, worst ${worst}ms`);

  await burstType('w', 16);
  const phase3 = await page.evaluate(() => window.__caret.jumps.slice());
  for (const j of phase3.slice(0, 8)) console.log(`    JUMP ${j.from} -> ${j.to} (typed ${j.typedBetween})`);
  check('phase 3: caret stable on a big file across auto-saves',
    phase3.length === 0, `${phase3.length} unexplained move(s)`);

  /* ---- phase 4: prove the mechanism is a LAG RACE, not a poll ---------- */
  // Hypothesis: the render round trip (~300ms on this file) is slower than
  // the next keystroke, so React hands Monaco a `value` that is already
  // stale, and the mismatch triggers the full-document replace.
  // Prediction A: typing FASTER than the round trip multiplies the jumps.
  // Prediction B: typing SLOWER than it eliminates them entirely.
  // If both hold, nothing else needs to be invoked to explain the symptom.

  await armAt(500, 10);
  for (let i = 0; i < 30; i++) await page.keyboard.type('f', { delay: 0 });   // faster than the round trip
  await page.waitForTimeout(2500);
  const fast = await page.evaluate(() => window.__caret.jumps.slice());
  console.log(`\n    fast typing (no gap):      ${fast.length} unexplained move(s)`);
  for (const j of fast) console.log(`      ${j.from} -> ${j.to} (typed ${j.typedBetween} between)`);

  await armAt(500, 10);
  for (let i = 0; i < 30; i++) {
    await page.keyboard.type('s', { delay: 0 });
    await page.waitForTimeout(1200);                                          // slower than the round trip
  }
  const slow = await page.evaluate(() => window.__caret.jumps.slice());
  console.log(`    slow typing (1200ms gap):  ${slow.length} unexplained move(s)`);
  for (const j of slow) console.log(`      ${j.from} -> ${j.to} (typed ${j.typedBetween} between)`);

  // Post-fix these both assert ZERO. They were written the other way round
  // while the cause was being established -- 4A's job then was to prove that
  // outrunning the render round trip is what produces the jump. Leaving that
  // assertion in place would mean the gate passes only while the bug survives.
  check('phase 4A: no jumps even when typing outruns the render round trip',
    fast.length === 0, `${fast.length} move(s)`);
  check('phase 4B: no jumps when typing slower than it',
    slow.length === 0, `${slow.length} move(s)`);

  await page.evaluate(() => clearInterval(window.__caretTimer));
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_caret-repro.png') });
} catch (err) {
  check('harness completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
