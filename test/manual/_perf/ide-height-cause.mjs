/**
 * Second half of the /ide height diagnosis: WHICH box is tall, and which single
 * declaration is responsible.
 *
 * Part 1 enumerates every element over 1500px with its parent, so the tall box
 * is named rather than inferred. Part 2 is a one-variable experiment: apply one
 * candidate fix at a time from the devtools side and re-measure the document
 * height, changing nothing else.
 *
 * Throwaway data root; never touches D:\ExSecAI-Data or the running dashboard.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PORT = Number(process.env.PROBE_PORT || 3985);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-idecause-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-idecause-ws-'));
fs.writeFileSync(
  path.join(wsRoot, 'BIG.md'),
  '# big\n\n' + Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of the long markdown fixture.`).join('\n\n') + '\n',
);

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

const TALL = () => {
  const out = [];
  const describe = (el) => {
    if (!el) return '(none)';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''}`;
  };
  for (const el of document.querySelectorAll('*')) {
    const h = el.offsetHeight || 0;
    if (h <= 1500) continue;
    let depth = 0;
    for (let p = el.parentElement; p; p = p.parentElement) depth++;
    const cs = getComputedStyle(el);
    out.push({
      depth,
      el: describe(el),
      parent: describe(el.parentElement),
      h: Math.round(h),
      scrollH: Math.round(el.scrollHeight),
      height: cs.height,
      minHeight: cs.minHeight,
      position: cs.position,
      flex: cs.flex,
    });
  }
  return out.sort((a, b) => a.depth - b.depth);
};

let browser = null;
try {
  await waitForServer();
  const created = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cause', directory: wsRoot }),
  })).json();
  const wsId = created.id || created.workspace?.id;

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => { localStorage.setItem('ide.panelPos', 'right'); });
  await page.goto(`${ORIGIN}/ide/${wsId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ide-root', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 3000));
  await page.getByText('BIG.md', { exact: true }).first().click();
  await page.getByText('Paragraph 1 of the long markdown fixture.').first().waitFor({ timeout: 20000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));

  const before = await page.evaluate(() => document.documentElement.scrollHeight);
  console.log(`\ndocument.scrollHeight with the long file open: ${before}px (viewport 900)\n`);
  console.log('--- every element over 1500px, shallowest first (top 18) ---');
  for (const r of (await page.evaluate(TALL)).slice(0, 18)) {
    console.log(`  d${r.depth}  ${r.el}\n        parent=${r.parent}  offset=${r.h} scroll=${r.scrollH} height=${r.height} min-height=${r.minHeight} pos=${r.position} flex=${r.flex}`);
  }

  // --- one-variable experiments, applied and reverted one at a time ----------
  const experiments = [
    {
      name: 'A: min-height:0 on the Layout content column (the flex-1 wrapper around <Outlet/>)',
      apply: `document.querySelector('main > div.flex-1')?.style.setProperty('min-height','0','important')`,
      revert: `document.querySelector('main > div.flex-1')?.style.removeProperty('min-height')`,
    },
    {
      name: 'B: height:100% + min-height:0 on <main> (cap it at the shell row instead of min-h-screen)',
      apply: `(m=>{m.style.setProperty('height','100%','important');m.style.setProperty('min-height','0','important');})(document.querySelector('main'))`,
      revert: `(m=>{m.style.removeProperty('height');m.style.removeProperty('min-height');})(document.querySelector('main'))`,
    },
    {
      name: 'C: h-screen on the outer shell row (div.flex.min-h-screen)',
      apply: `(d=>{d.style.setProperty('height','100vh','important');})(document.querySelector('#root > div'))`,
      revert: `(d=>{d.style.removeProperty('height');})(document.querySelector('#root > div'))`,
    },
    {
      name: 'D: C + A together (definite shell height AND a shrinkable content column)',
      apply: `(()=>{document.querySelector('#root > div').style.setProperty('height','100vh','important');
              document.querySelector('main > div.flex-1').style.setProperty('min-height','0','important');})()`,
      revert: `(()=>{document.querySelector('#root > div').style.removeProperty('height');
              document.querySelector('main > div.flex-1').style.removeProperty('min-height');})()`,
    },
    {
      name: 'E: D + overflow:hidden on the content column',
      apply: `(()=>{document.querySelector('#root > div').style.setProperty('height','100vh','important');
              const c=document.querySelector('main > div.flex-1');
              c.style.setProperty('min-height','0','important'); c.style.setProperty('overflow','hidden','important');})()`,
      revert: `(()=>{document.querySelector('#root > div').style.removeProperty('height');
              const c=document.querySelector('main > div.flex-1');
              c.style.removeProperty('min-height'); c.style.removeProperty('overflow');})()`,
    },
    {
      name: 'F: A + overflow:hidden on the content column, shell left as min-h-screen',
      apply: `(()=>{const c=document.querySelector('main > div.flex-1');
              c.style.setProperty('min-height','0','important'); c.style.setProperty('overflow','hidden','important');})()`,
      revert: `(()=>{const c=document.querySelector('main > div.flex-1');
              c.style.removeProperty('min-height'); c.style.removeProperty('overflow');})()`,
    },
  ];
  // The selectors above are the instrument. Prove they MATCH before believing a
  // "no" -- optional chaining on a miss is a silent no-op that reads as a
  // disproved hypothesis (this repo has shipped that mistake more than once).
  const found = await page.evaluate(() => ({
    shell: !!document.querySelector('#root > div'),
    content: !!document.querySelector('main > div.flex-1'),
    main: !!document.querySelector('main'),
  }));
  console.log(`\ninstrument check -- selectors match: ${JSON.stringify(found)}`);
  console.log('\n--- one-variable experiments (document.scrollHeight after each) ---');
  for (const ex of experiments) {
    await page.evaluate(ex.apply);
    await new Promise(r => setTimeout(r, 700));
    const after = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.evaluate(ex.revert);
    await new Promise(r => setTimeout(r, 400));
    const restored = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log(`  ${ex.name}\n      ${before} -> ${after}px  ${after <= 905 ? '*** FIXES IT ***' : '(no)'}   [reverted to ${restored}]`);
  }
} catch (err) {
  console.error('probe failed:', err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}
