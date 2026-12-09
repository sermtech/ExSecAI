/**
 * THROWAWAY audit harness for the /ide page. Measures only -- changes nothing.
 *
 * Safety: spawns its own dashboard against a mkdtemp DATA ROOT, never the
 * machine's D:\ExSecAI-Data (see the 2026-07-27 data-loss record). Setup and
 * teardown copied from test/manual/ide-page-browser-smoke.mjs.
 *
 * Usage: node test/manual/_ide-audit.mjs [--headed]
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.AUDIT_PORT || 3991);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');
const SHOTS = path.join(CODE_ROOT, 'test', 'manual', '_ide-audit');
fs.mkdirSync(SHOTS, { recursive: true });

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ideaudit-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ideaudit-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# ide audit\n\nhello from the audit workspace\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), 'notes\n');
fs.writeFileSync(path.join(wsRoot, 'app.ts'), 'const auditGreeting = "hello";\nconsole.log(auditGreeting);\n');

const out = [];
function say(...a) { const s = a.join(' '); out.push(s); console.log(s); }

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist missing');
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

let browser = null;
try {
  await waitForServer();

  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'IDE Audit', directory: wsRoot }),
  })).json();
  const wsId = created.id || created.workspace?.id;
  say(`workspace seeded id=${wsId} dir=${wsRoot}`);

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  const widths = () => page.evaluate(() => {
    const w = id => {
      const el = document.getElementById(id);
      return el ? Math.round(el.getBoundingClientRect().width * 100) / 100 : null;
    };
    return {
      sidebar: w('ide-sidebar'), center: w('ide-center'), tree: w('ide-tree'),
      leftRail: document.querySelector('[data-testid="ide-rail"][data-side="left"]')
        ? Math.round(document.querySelector('[data-testid="ide-rail"][data-side="left"]').getBoundingClientRect().width * 100) / 100 : null,
      rightRail: document.querySelector('[data-testid="ide-rail"][data-side="right"]')
        ? Math.round(document.querySelector('[data-testid="ide-rail"][data-side="right"]').getBoundingClientRect().width * 100) / 100 : null,
    };
  });

  async function fresh(label) {
    await page.goto(`${ORIGIN}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.ide-root', { timeout: 20000 });
    // Clear EVERYTHING: react-resizable-panels persists under its own key
    // prefix (not "ide"), so a partial clear leaves panes collapsed and every
    // later measurement starts from the wrong baseline.
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ide-tree', { timeout: 20000 });
    await sleep(3200);
    say(`\n--- ${label} --- baseline ${JSON.stringify(await widths())}`);
  }

  const shot = async (name) => {
    const p = path.join(SHOTS, name + '.png');
    await page.screenshot({ path: p });
    return p;
  };
  const shots = [];

  // =====================================================================
  // PROBLEM 1
  // =====================================================================
  await fresh('P1 baseline');
  shots.push(await shot('01-baseline'));

  // (a) buttons inside each pane's header
  const buttonInventory = await page.evaluate(() => {
    const describe = (b) => ({
      ariaLabel: b.getAttribute('aria-label'),
      title: b.getAttribute('title'),
      text: (b.textContent || '').trim().slice(0, 40),
      rect: (() => { const r = b.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
    });
    const paneInfo = (id) => {
      const el = document.getElementById(id);
      if (!el) return { missing: true };
      const paneTop = el.getBoundingClientRect().top;
      const all = [...el.querySelectorAll('button')].map(describe);
      // "header" = anything in the top 40px band of the pane
      const header = all.filter(b => b.rect.y - paneTop < 40);
      return { allButtonCount: all.length, headerButtons: header, allButtons: all.slice(0, 25) };
    };
    return { sidebar: paneInfo('ide-sidebar'), tree: paneInfo('ide-tree') };
  });
  say('\n(a) BUTTONS IN #ide-sidebar HEADER (top 40px band):');
  say(JSON.stringify(buttonInventory.sidebar.headerButtons, null, 1));
  say(`   (#ide-sidebar total buttons: ${buttonInventory.sidebar.allButtonCount})`);
  say('\n(a) BUTTONS IN #ide-tree HEADER (top 40px band):');
  say(JSON.stringify(buttonInventory.tree.headerButtons, null, 1));
  say(`   (#ide-tree total buttons: ${buttonInventory.tree.allButtonCount})`);
  say('\n(a) ALL buttons in #ide-tree:');
  say(JSON.stringify(buttonInventory.tree.allButtons, null, 1));

  // (b) Ctrl+Alt+B
  await fresh('P1b Ctrl+Alt+B');
  const bBefore = await widths();
  await page.locator('#ide-tree').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Control+Alt+b');
  await sleep(900);
  const bAfter = await widths();
  say(`(b) Ctrl+Alt+B  before=${JSON.stringify(bBefore)}\n            after =${JSON.stringify(bAfter)}`);
  shots.push(await shot('02-ctrl-alt-b'));

  // sanity comparison: Ctrl+B on the left
  await fresh('P1b-ctrl-B (left, control case)');
  const cbBefore = await widths();
  await page.keyboard.press('Control+b');
  await sleep(900);
  const cbAfter = await widths();
  say(`(b-control) Ctrl+B  before=${JSON.stringify(cbBefore)}\n                 after =${JSON.stringify(cbAfter)}`);

  // (c) status bar button
  await fresh('P1c status bar Toggle explorer pane');
  const cBefore = await widths();
  await page.getByRole('button', { name: 'Toggle explorer pane' }).click();
  await sleep(900);
  const cAfter = await widths();
  say(`(c) status "Toggle explorer pane"  before=${JSON.stringify(cBefore)}\n                                after =${JSON.stringify(cAfter)}`);
  const railInfo = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="ide-rail"][data-side="right"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height), x: Math.round(r.x) };
  });
  say(`(e) right rail after (c): ${JSON.stringify(railInfo)}`);
  shots.push(await shot('03-statusbar-collapsed-right'));

  // and back
  await page.getByRole('button', { name: 'Toggle explorer pane' }).click();
  await sleep(900);
  say(`(c) re-expand via same button: ${JSON.stringify(await widths())}`);

  // (d) DRAG the separators
  const separators = await page.evaluate(() => [...document.querySelectorAll('[role="separator"]')].map(el => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      orientation: el.getAttribute('aria-orientation'), cls: el.className.slice(0, 60),
    };
  }));
  say(`\nseparators found: ${JSON.stringify(separators, null, 1)}`);

  async function dragSeparator(sepIndex, toX, label) {
    const s = await page.evaluate((i) => {
      const el = [...document.querySelectorAll('[role="separator"]')][i];
      const r = el.getBoundingClientRect();
      return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
    }, sepIndex);
    await page.mouse.move(s.cx, s.cy);
    await page.mouse.down();
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(s.cx + (toX - s.cx) * (i / steps), s.cy);
      await sleep(45);
    }
    await sleep(250);
    const mid = await widths();
    await page.mouse.up();
    await sleep(900);
    const after = await widths();
    say(`(d) ${label}  duringDrag=${JSON.stringify(mid)}\n        afterDrop =${JSON.stringify(after)}`);
    return after;
  }

  // INSTRUMENT VALIDATION: drag the RIGHT separator LEFT by 150px. If the tree
  // does not widen, the drag harness itself is broken and every (d) result
  // below would be a false negative.
  await fresh('P1d-control drag RIGHT separator LEFT 150px (instrument check)');
  const ctlBefore = await widths();
  const ctlIdx = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[role="separator"]')];
    const v = all.map((el, i) => ({ i, r: el.getBoundingClientRect() })).filter(o => o.r.width < 10 && o.r.height > 100);
    v.sort((a, b) => a.r.x - b.r.x);
    return { left: v[0]?.i ?? null, right: v[v.length - 1]?.i ?? null };
  });
  const ctlSepX = await page.evaluate((i) => {
    const r = [...document.querySelectorAll('[role="separator"]')][i].getBoundingClientRect();
    return r.x + r.width / 2;
  }, ctlIdx.right);
  const ctlAfter = await dragSeparator(ctlIdx.right, ctlSepX - 150, 'CONTROL: RIGHT separator -150px');
  say(`(d-control) before=${JSON.stringify(ctlBefore)}  -> tree ${ctlBefore.tree} => ${ctlAfter.tree}  INSTRUMENT ${ctlAfter.tree > ctlBefore.tree + 50 ? 'WORKS' : 'SUSPECT'}`);
  shots.push(await shot('04a-control-drag'));

  // RIGHT separator dragged to the right edge
  await fresh('P1d drag RIGHT separator to right edge');
  const dRightBefore = await widths();
  const vSeps = separators.filter(s => s.w < 10 && s.h > 100);
  say(`(d) vertical separators (w<10,h>100): ${JSON.stringify(vSeps)}`);
  // recompute indices live
  const sepIdx = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[role="separator"]')];
    const v = all.map((el, i) => ({ i, r: el.getBoundingClientRect() })).filter(o => o.r.width < 10 && o.r.height > 100);
    v.sort((a, b) => a.r.x - b.r.x);
    return { left: v[0]?.i ?? null, right: v[v.length - 1]?.i ?? null, count: v.length };
  });
  say(`(d) separator indices: ${JSON.stringify(sepIdx)}`);
  const dRightAfter = await dragSeparator(sepIdx.right, 1438, 'RIGHT separator -> x=1438');
  say(`(d) RIGHT drag before=${JSON.stringify(dRightBefore)}`);
  shots.push(await shot('04-drag-right-separator'));

  // LEFT separator dragged to the left edge (comparison)
  await fresh('P1d drag LEFT separator to left edge');
  const dLeftBefore = await widths();
  const sepIdx2 = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[role="separator"]')];
    const v = all.map((el, i) => ({ i, r: el.getBoundingClientRect() })).filter(o => o.r.width < 10 && o.r.height > 100);
    v.sort((a, b) => a.r.x - b.r.x);
    return { left: v[0]?.i ?? null, right: v[v.length - 1]?.i ?? null };
  });
  const dLeftAfter = await dragSeparator(sepIdx2.left, 2, 'LEFT separator -> x=2');
  say(`(d) LEFT drag before=${JSON.stringify(dLeftBefore)}`);
  shots.push(await shot('05-drag-left-separator'));

  // (e) rail presence with right collapsed (via keyboard/status, whichever worked)
  await fresh('P1e rail check');
  await page.getByRole('button', { name: 'Toggle explorer pane' }).click();
  await sleep(900);
  const railFinal = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="ide-rail"][data-side="right"]');
    if (!el) return { present: false };
    const r = el.getBoundingClientRect();
    return { present: true, visible: r.width > 0 && r.height > 0, w: Math.round(r.width * 100) / 100, h: Math.round(r.height), x: Math.round(r.x) };
  });
  say(`(e) right rail: ${JSON.stringify(railFinal)}  treeWidth=${(await widths()).tree}`);
  shots.push(await shot('06-right-rail'));

  // =====================================================================
  // PROBLEM 2 -- vertical stack
  // =====================================================================
  await fresh('P2 vertical measurements');
  const vert = await page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100,
        height: Math.round(r.height * 100) / 100,
      };
    };
    const desc = (el) => el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${(typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 6).join('.')}` : null;

    const ideRoot = document.querySelector('.ide-root');
    const header = document.querySelector('header');
    const main = document.querySelector('main');
    const projTabs = document.querySelector('[role="tablist"][aria-label="Projects"]');
    const projTabsStrip = projTabs ? projTabs.parentElement : null;
    const explorerBtn = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Toggle explorer pane');
    let statusBar = null;
    if (explorerBtn) {
      let n = explorerBtn.parentElement;
      while (n && !(n.className && String(n.className).includes('h-[22px]'))) n = n.parentElement;
      statusBar = n;
    }

    // ancestor chain of .ide-root up to body
    const chain = [];
    let n = ideRoot;
    while (n && n !== document.body) {
      const cs = getComputedStyle(n);
      const r = n.getBoundingClientRect();
      chain.push({
        tag: n.tagName.toLowerCase(),
        id: n.id || null,
        classes: (typeof n.className === 'string' ? n.className : ''),
        paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom,
        marginTop: cs.marginTop, marginBottom: cs.marginBottom,
        height: Math.round(r.height * 100) / 100,
        top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100,
        display: cs.display, position: cs.position, overflowY: cs.overflowY,
      });
      n = n.parentElement;
    }
    if (n === document.body) {
      const cs = getComputedStyle(document.body);
      const r = document.body.getBoundingClientRect();
      chain.push({
        tag: 'body', id: null, classes: document.body.className,
        paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom,
        marginTop: cs.marginTop, marginBottom: cs.marginBottom,
        height: Math.round(r.height * 100) / 100,
        top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100,
        display: cs.display, position: cs.position, overflowY: cs.overflowY,
      });
    }
    const htmlCs = getComputedStyle(document.documentElement);

    return {
      innerHeight: window.innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      bodyScrollHeight: document.body.scrollHeight,
      html: { paddingTop: htmlCs.paddingTop, paddingBottom: htmlCs.paddingBottom, marginTop: htmlCs.marginTop, marginBottom: htmlCs.marginBottom, height: Math.round(document.documentElement.getBoundingClientRect().height * 100) / 100 },
      boxes: {
        header: { desc: desc(header), ...box(header) },
        main: { desc: desc(main), ...box(main) },
        ideRoot: { desc: desc(ideRoot), ...box(ideRoot) },
        projectTabs: { desc: desc(projTabsStrip), ...box(projTabsStrip) },
        statusBar: { desc: desc(statusBar), ...box(statusBar) },
      },
      chain,
    };
  });

  say('\n===== PROBLEM 2 MEASUREMENTS =====');
  say(`window.innerHeight = ${vert.innerHeight}`);
  say(`documentElement.scrollHeight = ${vert.scrollHeight}   clientHeight = ${vert.clientHeight}   (diff ${vert.scrollHeight - vert.clientHeight})`);
  say(`body.scrollHeight = ${vert.bodyScrollHeight}`);
  say(`html computed: ${JSON.stringify(vert.html)}`);
  say('\nBOXES:');
  for (const [k, v] of Object.entries(vert.boxes)) {
    say(`  ${k.padEnd(12)} top=${String(v.top).padStart(8)} bottom=${String(v.bottom).padStart(8)} height=${String(v.height).padStart(8)}  ${v.desc}`);
  }
  say('\nANCESTOR CHAIN (.ide-root -> body):');
  for (const c of vert.chain) {
    say(`  <${c.tag}${c.id ? '#' + c.id : ''}> class="${c.classes}"`);
    say(`      pt=${c.paddingTop} pb=${c.paddingBottom} mt=${c.marginTop} mb=${c.marginBottom} h=${c.height} top=${c.top} bottom=${c.bottom} display=${c.display} pos=${c.position} overflowY=${c.overflowY}`);
  }

  const gapAbove = vert.boxes.ideRoot.top - (vert.boxes.header.bottom ?? 0);
  const gapBelow = vert.innerHeight - (vert.boxes.statusBar.bottom ?? vert.boxes.ideRoot.bottom);
  say(`\nGAP ABOVE .ide-root (header.bottom -> ideRoot.top) = ${Math.round(gapAbove * 100) / 100}px`);
  say(`GAP BELOW status bar (statusBar.bottom -> innerHeight) = ${Math.round(gapBelow * 100) / 100}px`);
  say(`ideRoot height = ${vert.boxes.ideRoot.height}  (100vh-6rem would be ${vert.innerHeight - 96})`);

  shots.push(await shot('07-vertical-viewport'));
  const fullPath = path.join(SHOTS, '08-fullpage.png');
  await page.screenshot({ path: fullPath, fullPage: true });
  shots.push(fullPath);

  say(`\nconsole errors: ${consoleErrors.length} ${consoleErrors.slice(0, 3).join(' | ')}`);
  say('\nSCREENSHOTS:');
  for (const s of shots) say('  ' + s);
} catch (err) {
  say('HARNESS ERROR: ' + String(err));
  say(String(err.stack || '').slice(0, 1200));
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}

fs.writeFileSync(path.join(SHOTS, 'report.txt'), out.join('\n'));
console.log('\nreport written to ' + path.join(SHOTS, 'report.txt'));
