/**
 * DIAGNOSTIC PROBE (not a gate) for the reported /ide defect: with the terminal
 * BESIDE the editor, opening files or using the terminal eventually makes the
 * whole page grow taller than the viewport, so the user has to scroll the
 * document to reach the status bar.
 *
 * It measures rather than reasons: at each step it reports the document's
 * scrollHeight against the viewport, and walks the DOM picking the child with
 * the lowest bottom edge at every level, so the chain names the element that is
 * actually pushing the page down and the ancestor that failed to contain it.
 *
 * Throwaway data root and throwaway workspace, per the 2026-07-27 data-loss
 * record -- it never touches D:\ExSecAI-Data or the running dashboard.
 *
 * Usage:  node test/manual/_perf/ide-height-probe.mjs [--headed] [--pos=right|bottom]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PORT = Number(process.env.PROBE_PORT || 3986);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
const POS = (process.argv.find(a => a.startsWith('--pos=')) || '--pos=right').split('=')[1];

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ideprobe-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ideprobe-ws-'));
// A LONG markdown file and a LONG code file: intrinsic content height is the
// suspected input, so the fixtures have to actually be tall.
fs.writeFileSync(
  path.join(wsRoot, 'BIG.md'),
  '# big\n\n' + Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of the long markdown fixture.`).join('\n\n') + '\n',
);
fs.writeFileSync(
  path.join(wsRoot, 'big.ts'),
  Array.from({ length: 600 }, (_, i) => `export const line${i} = ${i}; // long code fixture`).join('\n') + '\n',
);
fs.writeFileSync(path.join(wsRoot, 'small.md'), '# small\n\nshort file\n');

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d.toString(); });
child.stderr.on('data', d => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server never came up\n' + serverLog.slice(-2000));
}

function cleanup() {
  try { child.kill(); } catch { /* gone */ }
  try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch { /* locked */ }
  try { fs.rmSync(wsRoot, { recursive: true, force: true }); } catch { /* locked */ }
}

/** Runs IN the page: the tallest chain, level by level. */
const MEASURE = () => {
  const describe = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 4).join('.') : '';
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''}`;
  };
  const chain = [];
  let node = document.body;
  for (let depth = 0; depth < 24 && node; depth++) {
    const cs = getComputedStyle(node);
    chain.push({
      el: describe(node),
      offsetHeight: Math.round(node.offsetHeight),
      clientHeight: Math.round(node.clientHeight),
      scrollHeight: Math.round(node.scrollHeight),
      minHeight: cs.minHeight,
      height: cs.height,
      flex: cs.flex,
      overflowY: cs.overflowY,
      display: cs.display,
    });
    const kids = Array.from(node.children).filter(k => k.getBoundingClientRect().height > 0);
    if (!kids.length) break;
    // The child reaching furthest down is the one pushing this level.
    node = kids.reduce((a, b) => (b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a));
  }
  return {
    docScrollHeight: Math.round(document.documentElement.scrollHeight),
    bodyScrollHeight: Math.round(document.body.scrollHeight),
    innerHeight: window.innerHeight,
    chain,
  };
};

function report(label, m) {
  const over = m.docScrollHeight - m.innerHeight;
  console.log(`\n=== ${label} ===`);
  console.log(`document.scrollHeight=${m.docScrollHeight}  innerHeight=${m.innerHeight}  OVERFLOW=${over > 1 ? '+' + over + 'px' : 'none'}`);
  for (const r of m.chain) {
    console.log(
      `   ${r.el}\n      offset=${r.offsetHeight} client=${r.clientHeight} scroll=${r.scrollHeight}` +
      `  height=${r.height} min-height=${r.minHeight} flex=${r.flex} overflow-y=${r.overflowY}`,
    );
  }
  return over;
}

let browser = null;
const overflows = {};
try {
  await waitForServer();
  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Height Probe', directory: wsRoot }),
  })).json();
  const wsId = created.id || created.workspace?.id;
  console.log(`workspace ${wsId} at ${wsRoot}`);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push(String(err)));

  // Terminal BESIDE the editor from the first paint -- the reported condition --
  // seeded before any script runs so no toggle animation is in the measurement.
  await page.addInitScript((pos) => { localStorage.setItem('ide.panelPos', pos); }, POS);

  await page.goto(`${ORIGIN}/ide/${wsId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ide-root', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 3500));
  overflows.baseline = report(`baseline (panel ${POS}, nothing open)`, await page.evaluate(MEASURE));

  if (process.argv.includes('--terminal-only')) {
    // Does the TERMINAL alone do it, with no file ever opened? The user named
    // both, and the answer decides whether xterm is a cause or a follower.
    // The visible IDE terminal. `.xterm-helper-textarea` is deliberately
    // invisible, so clicking it is a silent no-op and nothing is ever typed.
    const t = page.locator('#ide-terms .terminal.xterm:visible').first();
    await t.click();
    await page.keyboard.type('1..400 | ForEach-Object { "probe line $_" }');
    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 8000));
    report('after 400 lines of terminal output, NO file ever opened', await page.evaluate(MEASURE));
    throw { skip: true };
  }

  await page.getByText('BIG.md', { exact: true }).first().click();
  await page.getByText('Paragraph 1 of the long markdown fixture.').first()
    .waitFor({ timeout: 20000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  overflows.longMarkdown = report('after opening a 400-paragraph markdown file', await page.evaluate(MEASURE));

  await page.getByText('big.ts', { exact: true }).first().click();
  await page.waitForSelector('.monaco-editor', { timeout: 60000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 2000));
  overflows.longCode = report('after opening a 600-line code file in Monaco', await page.evaluate(MEASURE));

  // Terminal output: type a loop into the live PTY and let it print.
  const term = page.locator('#ide-terms .terminal.xterm:visible').first();
  if (await term.count()) {
    await term.click();
    await page.keyboard.type('1..300 | ForEach-Object { "probe line $_" }');
    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 6000));
    overflows.terminalOutput = report('after 300 lines of terminal output', await page.evaluate(MEASURE));
  } else {
    console.log('\n(no xterm textarea found -- terminal step skipped)');
  }

  await page.screenshot({ path: path.join(CODE_ROOT, 'test', 'manual', '_perf', `_ide-height-${POS}.png`), fullPage: false });

  console.log('\n--- summary (px of document overflow beyond the viewport) ---');
  for (const [k, v] of Object.entries(overflows)) console.log(`  ${k}: ${v > 1 ? '+' + v : 0}`);
  console.log(`console errors: ${consoleErrors.length}`);
  if (consoleErrors.length) console.log(consoleErrors.slice(0, 5).join('\n'));
} catch (err) {
  console.error('probe failed:', err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}
