/**
 * Real-Chrome baseline for the three chat surfaces -- Phase 0 of the
 * consolidation in docs/plans/2026-08-09-chat-surface-consolidation-design.md.
 *
 * Phases 1 and 2 move ~450 lines of handler logic out of ChatPanel, AgentLane
 * and AgentDock and merge their chrome onto one shell. Phase 1 is supposed to
 * be invisible. This is what makes "invisible" checkable instead of asserted.
 *
 * TWO artifacts per surface, because they answer different questions:
 *
 *   <name>.json  a STRUCTURAL manifest -- the accessible names of every visible
 *                control, plus region presence and counts. This is the gate.
 *                `--check` diffs it and names what changed. A pixel diff cannot
 *                do that: it says "something moved" and leaves you to find it.
 *   <name>.png   a screenshot, for human eyes. NOT a gate. Fonts, themes and
 *                antialiasing all move it without anything being wrong.
 *
 * The manifest deliberately includes the app-shell nav. It is identical before
 * and after, so it cancels in the diff, and scoping it out would need a
 * container selector per surface -- the fragile part of exactly this kind of
 * harness.
 *
 * Runs against a THROWAWAY data root on a spare port, never D:\ExSecAI-Data:
 * partly for the reason recorded on 2026-07-27 (a live retention sweep
 * destroyed ~662MB of user downloads), and partly because a baseline compared
 * against live data that changes underneath it is not a baseline.
 *
 * Usage:
 *   node test/manual/chat-surface-baseline.mjs            capture (writes the baseline)
 *   node test/manual/chat-surface-baseline.mjs --check     compare against it
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3986);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT_DIR = path.join(CODE_ROOT, 'test', 'manual', '_baseline', 'chat-surface');
const CHECK = process.argv.includes('--check');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-baseline-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-baseline-ws-'));

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

async function waitForServer(child, timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/status`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${serverLog.slice(-1500)}`);
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`server did not come up\n${serverLog.slice(-1500)}`);
}

/**
 * Build the client BEFORE measuring anything.
 *
 * The server serves `dist/`, which is gitignored, so a source change is
 * invisible until it is rebuilt. Leaving that to the caller produced a false
 * result the first time it mattered: a baseline was captured against a dist
 * that still contained a mutation, so re-applying that mutation compared
 * mutated-to-mutated and reported ALL CHECKS PASSED. Building here makes the
 * artifact and the source provably the same thing.
 *
 * SKIP_BUILD=1 opts out when iterating on the harness itself.
 */
function buildClient() {
  if (process.env.SKIP_BUILD === '1') {
    console.log('SKIP_BUILD=1 -- measuring whatever is already in dist/\n');
    return;
  }
  const t0 = Date.now();
  const r = spawnSync('npx', ['vite', 'build'], {
    cwd: path.join(CODE_ROOT, 'scripts', 'dashboard', 'client'),
    encoding: 'utf8', shell: true, windowsHide: true,
  });
  if (r.status !== 0) {
    console.error('vite build FAILED:\n' + (r.stderr || r.stdout || '').slice(-2000));
    process.exit(1);
  }
  console.log(`client built in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
}
buildClient();

// A git repo, because the workspace agent surface reads a diff and the worktree
// helpers assume one. An un-inited dir makes the Changes panel error rather
// than render empty, which would be a baseline of a broken page.
spawnSync('git', ['init', '-q'], { cwd: wsRoot, windowsHide: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# baseline workspace\n');
spawnSync('git', ['add', '-A'], { cwd: wsRoot, windowsHide: true });
spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'seed'],
  { cwd: wsRoot, windowsHide: true });

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', d => { serverLog += d.toString(); });
child.stderr.on('data', d => { serverLog += d.toString(); });

function cleanup() {
  try { child.kill(); } catch { /* already gone */ }
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(wsRoot, { recursive: true, force: true });
}

/**
 * The structural fingerprint of whatever is on screen.
 *
 * Accessible name, resolved the way a user identifies a control: its label,
 * else its title, else its text. Sorted and de-duplicated so that a pure
 * re-ordering inside a row does not read as a change -- the consolidation
 * WILL re-order the header, and that is expected; a control appearing or
 * disappearing is what matters.
 */
async function fingerprint(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const nameOf = (el) =>
      (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '')
        .replace(/\s+/g, ' ').trim().slice(0, 60);

    // Controls whose LABEL encodes live environment state rather than
    // structure. They flipped between two runs of this harness -- the scheduler
    // pauses, a clock ticks, a chat may or may not exist yet on a fresh data
    // root -- and reported a structural change where none had happened. The
    // gate is about which controls EXIST, so these are excluded by name rather
    // than being allowed to produce false failures.
    const VOLATILE = [
      /^Scheduler /,             // active <-> paused
      /^Run Now/,                // carries the supervisor's state
      /^Click to rename$/,       // only present once a chat record exists
      /^\d/,                     // clock / date chips
    ];
    const stable = (name) => !VOLATILE.some((re) => re.test(name));

    const buttons = [...document.querySelectorAll('button')]
      .filter(visible).map(nameOf).filter(Boolean).filter(stable);
    const tabs = [...document.querySelectorAll('[role="tab"]')]
      .filter(visible).map(nameOf).filter(Boolean);

    return {
      buttons: [...new Set(buttons)].sort(),
      tabs: [...new Set(tabs)].sort(),
      textareas: [...document.querySelectorAll('textarea')].filter(visible).length,
      hasComposer: [...document.querySelectorAll('textarea')].some(visible),
    };
  });
}

function diffManifest(before, after) {
  const notes = [];
  for (const key of ['buttons', 'tabs']) {
    const b = new Set(before[key] || []);
    const a = new Set(after[key] || []);
    const gone = [...b].filter(x => !a.has(x));
    const added = [...a].filter(x => !b.has(x));
    if (gone.length) notes.push(`${key} REMOVED: ${gone.join(' | ')}`);
    if (added.length) notes.push(`${key} ADDED: ${added.join(' | ')}`);
  }
  for (const key of ['textareas', 'hasComposer']) {
    if (before[key] !== after[key]) notes.push(`${key}: ${before[key]} -> ${after[key]}`);
  }
  return notes;
}

async function record(page, name) {
  const manifest = await fingerprint(page);
  const jsonPath = path.join(OUT_DIR, `${name}.json`);
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), fullPage: false });

  if (!CHECK) {
    fs.writeFileSync(jsonPath, JSON.stringify(manifest, null, 2) + '\n');
    check(`captured ${name} (${manifest.buttons.length} controls)`, manifest.hasComposer,
      manifest.hasComposer ? '' : 'NO COMPOSER -- the surface did not open');
    return;
  }

  if (!fs.existsSync(jsonPath)) {
    check(`${name} has a stored baseline`, false, 'run without --check first');
    return;
  }
  const before = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const notes = diffManifest(before, manifest);
  check(`${name} is structurally unchanged`, notes.length === 0, notes.join(' ;; '));
}

fs.mkdirSync(OUT_DIR, { recursive: true });

let browser;
try {
  await waitForServer(child);
  console.log(`server up on ${PORT}, data root ${dataRoot}\n`);

  const res = await fetch(`${BASE}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'baseline-ws', directory: wsRoot }),
  });
  const ws = await res.json();
  check('workspace created', res.ok && !!ws.id, `got ${res.status}`);
  if (!ws.id) throw new Error('cannot continue without a workspace');

  // channel:'chrome' -- the BUNDLED chromium is firewall-blocked on this
  // machine and returns ERR_NETWORK_ACCESS_DENIED for every URL including
  // localhost. Recorded in CLAUDE.md; do not "simplify" this away.
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  // --- 1. Main chat (ChatPanel), NARROW -----------------------------------
  // The default panel width is 400px, under the 640px threshold, so this is the
  // COLLAPSED header: most actions are folded into an overflow menu.
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav, [role="navigation"], main', { timeout: 30000 });
  const fab = page.locator('button[title="Open Panel"]');
  await fab.waitFor({ state: 'visible', timeout: 30000 });
  await fab.click();
  await page.waitForSelector('textarea', { timeout: 30000 });
  await page.waitForTimeout(600);
  await record(page, 'chatpanel');

  // --- 1b. Main chat, collapsed OVERFLOW MENU OPEN ------------------------
  // Without this the gate is blind to every control inside the menu. Proved:
  // turning ChatPanel's `fast` capability OFF changed nothing in the manifest
  // above, because Fast lives in this menu at the default width.
  const overflow = page.locator('button[title="More options"]');
  if (await overflow.count()) {
    await overflow.first().click();
    await page.waitForTimeout(400);
    await record(page, 'chatpanel-overflow');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  } else {
    check('chatpanel overflow menu found', false, 'no More options button at 400px');
  }

  // --- 1c. Main chat, WIDE -------------------------------------------------
  // Above 640px the same actions render inline instead. Two different branches
  // of the same header, so both are captured; a merge that drops a control from
  // one of them is otherwise invisible.
  await page.evaluate(() => localStorage.setItem('secretary-panel-width', '900'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('textarea', { timeout: 30000 });
  await page.waitForTimeout(700);
  await record(page, 'chatpanel-wide');
  await page.evaluate(() => localStorage.removeItem('secretary-panel-width'));

  // ChatPanel is mounted in Layout and its open/closed state persists in
  // localStorage, so it stays open across navigation and renders BESIDE the
  // workspace surfaces. The first run of this harness captured it inside the
  // agentlane and agentdock manifests -- 54 and 49 controls that were really
  // two surfaces each, which would have reported a ChatPanel change as an
  // AgentLane regression. Closed through the storage key rather than by
  // clicking, so it cannot depend on a button label.
  await page.evaluate(() => localStorage.setItem('secretary-chat-panel-open', 'false'));

  // --- 2. Workspace agent (AgentLane) -------------------------------------
  await page.goto(`${BASE}/workspaces/${ws.id}`, { waitUntil: 'domcontentloaded' });
  const agentTab = page.locator('[role="tab"]', { hasText: /^Agent$/ });
  await agentTab.waitFor({ state: 'visible', timeout: 30000 });
  await agentTab.click();
  await page.waitForSelector('textarea', { timeout: 30000 });
  await page.waitForTimeout(900);
  await record(page, 'agentlane');

  // --- 3. Lesson dock (AgentDock) -----------------------------------------
  const lessonsTab = page.locator('[role="tab"]', { hasText: /Lesson/i });
  if (await lessonsTab.count()) {
    await lessonsTab.first().click();
    await page.waitForTimeout(900);
    // The lessons surface mounts a course list and a runtime before the
    // toolbar settles; a single immediate probe found no toggle on one run and
    // found it on the next, so wait for it rather than reporting a product
    // failure that was really a timing one.
    const chatToggle = page.locator('button[title*="lesson chat"]');
    await chatToggle.first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    if (await chatToggle.count()) {
      await chatToggle.first().click();
      await page.waitForTimeout(900);
      await record(page, 'agentdock');
    } else {
      check('agentdock: lesson chat toggle found', false,
        'the Lessons surface rendered but exposed no chat toggle');
    }
  } else {
    check('agentdock: Lessons tab found', false, 'no Lessons tab on the workspace page');
  }

  check('no console errors on any surface', consoleErrors.length === 0,
    consoleErrors.slice(0, 3).join(' ;; '));

  console.log(`\nartifacts in ${OUT_DIR}`);
} catch (err) {
  check('harness ran to completion', false, String(err).slice(0, 500));
} finally {
  if (browser) await browser.close().catch(() => {});
  cleanup();
}

console.log(failed === 0 ? '\nALL CHECKS PASSED' : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
