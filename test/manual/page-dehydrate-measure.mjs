/**
 * Phase 0 of docs/plans/2026-07-31-page-agent-adoption.md: MEASURE what real ExSecAI routes
 * cost the dehydrator, in real Chrome, against a SEEDED THROWAWAY data root.
 *
 * Boots the dashboard against a fresh temp data root (never D:\ExSecAI-Data -- its retention
 * sweep is live at all times and destroyed 662 MB of user files in July, see CLAUDE.md), seeds
 * one workspace so `/workspaces/:id` is a real route rather than an empty shell, then for each
 * of the five routes named in the plan's "Done when" -- Dashboard `/`, `/tasks`, `/settings`,
 * `/captures`, and the seeded workspace -- at 1280px and 390px:
 *   - navigates, waits for the shared nav landmark plus a settle window (no networkidle: the
 *     app holds one multiplexed SSE connection open at all times, so networkidle never fires,
 *     per the 2026-07-28 perf entry in CLAUDE.md),
 *   - calls the ONE in-app copy via `page.evaluate(() => window.__exsecaiDehydrate())`,
 *   - records element count, truncation, serialized chars, estimated tokens (chars/4 -- an
 *     ESTIMATE; no tokenizer ships in the client), and the dehydrate wall time.
 *
 * Also checked, per the plan's Gherkin (section 3):
 *   - zero page console errors and exit 0 across the whole run;
 *   - no `#playwright-highlight-container` overlay exists after a dehydrate call (dom_tree.js
 *     never highlights anything when doHighlightElements is false -- gotcha 2 -- so this is a
 *     structural guarantee, checked here rather than assumed);
 *   - a `data-page-agent-ignore="true"` subtree is excluded from the element list.
 *
 * `/files` is measured too, as a labeled BONUS row, exactly as the plan's section 10
 * recommends ("Phase 0 should add /files as a sixth measured route... one route added to
 * MEASUREMENT only, not to any gate scope") -- Monaco/xterm/FullCalendar-class heavy widgets
 * were flagged as unassessed risk, and it costs nothing extra to look.
 *
 * Usage: node test/manual/page-dehydrate-measure.mjs
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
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

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

// --- seed a THROWAWAY data root + a throwaway workspace directory ----------
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-dehydrate-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-dehydrate-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# Phase 0 measure workspace\n\nSeeded for token/latency measurement.\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), '- item one\n- item two\n- item three\n');
fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'measure-fixture', version: '0.0.0' }, null, 2));

const child = spawn(process.execPath, [path.join(CODE_ROOT, 'scripts', 'dashboard', 'server', 'index.js')], {
  cwd: CODE_ROOT,
  env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(PORT), NODE_ENV: 'test' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function waitForServer(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(`${ORIGIN}/api/status`)).ok) return; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${serverLog.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not start in time\n${serverLog.slice(-2000)}`);
}

/** Wait for the shared nav landmark (present on every route) plus a settle window. Never
 *  networkidle -- the app holds a persistent multiplexed SSE connection open, so networkidle
 *  never resolves. */
async function settle(page) {
  // The aria-label lives on the <aside> wrapper (Layout.tsx), not the inner <nav> -- verified
  // by reading the component after an earlier version of this selector (`nav[aria-label=...]`)
  // never matched anything and hung every navigation for the full 20s timeout.
  await page.locator('aside[aria-label="Main navigation"]').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
}

/**
 * goto + settle, retried once with a hard reload. Cheap insurance against a one-off Chrome
 * launch/navigation hiccup (a bare `browserType.launch` transiently reported "Target page,
 * context or browser has been closed" once while diagnosing this harness, unrelated to any
 * route). A genuine per-route failure fails identically on the retry, so this does not mask one.
 */
async function gotoAndSettle(page, url) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await settle(page);
  } catch (err) {
    console.log(`  (retrying navigation to ${url} after: ${err.message.split('\n')[0]})`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await settle(page);
  }
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}\n`);

  const workspace = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'phase0-measure', directory: wsRoot }),
  })).json();
  check(!!workspace?.id, `seeded workspace created (${workspace?.id})`, JSON.stringify(workspace));
  if (!workspace?.id) throw new Error('cannot continue without a seeded workspace');

  const routes = [
    { name: 'Dashboard', path: '/', bonus: false },
    { name: 'Tasks', path: '/tasks', bonus: false },
    { name: 'Settings', path: '/settings', bonus: false },
    { name: 'Captures', path: '/captures', bonus: false },
    { name: 'Workspace (seeded)', path: `/workspaces/${workspace.id}`, bonus: false },
    { name: 'Files (bonus, not gated)', path: '/files', bonus: true },
  ];
  const widths = [1280, 390];

  // channel:'chrome' -- the bundled chromium is firewall-blocked on this machine. Retried once:
  // observed one transient "Target page, context or browser has been closed" on a cold launch
  // with many other Chrome processes already alive on this box.
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }
  const rows = [];
  let ignoreSubtreeChecked = false;

  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: width >= 1280 ? 800 : 844 } });
    for (const route of routes) {
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
      if (process.env.DEHYDRATE_DEBUG) {
        page.on('console', (m) => console.log('  [console]', m.type(), m.text()));
        page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
        page.on('requestfailed', (r) => console.log('  [reqfailed]', r.url(), r.failure()?.errorText));
        page.on('response', (r) => { if (r.status() >= 400) console.log('  [badresp]', r.status(), r.url()); });
      }

      await gotoAndSettle(page, `${ORIGIN}${route.path}`);

      // --- data-page-agent-ignore opt-out, checked once on the Dashboard route ---
      if (route.path === '/' && width === 1280) {
        await page.evaluate(() => {
          const wrap = document.createElement('div');
          wrap.setAttribute('data-page-agent-ignore', 'true');
          const btn = document.createElement('button');
          btn.id = 'phase0-ignore-probe';
          btn.textContent = 'should be invisible to the dehydrator';
          wrap.appendChild(btn);
          document.body.appendChild(wrap);
        });
      }

      const result = await page.evaluate(() => window.__exsecaiDehydrate());

      // POSITIVE CONTROL, and the reason this harness can be believed at all. Every other
      // check here passes vacuously on an empty result: a route that rendered a white
      // screen has no overlay, no console errors and no leaked probe, so the table would
      // print a plausible row of zeros and the run would report success. An instrument
      // that cannot tell "measured nothing" from "measured a clean page" is not evidence.
      check(`${route.name} @${width}px: dehydrator returned a non-empty page`,
        result.count > 0 && result.text.length > 0,
        `count=${result.count} chars=${result.text.length} -- did the route render?`);

      if (route.path === '/' && width === 1280) {
        const found = result.elements.some((e) => e.id === 'phase0-ignore-probe');
        check('data-page-agent-ignore subtree excluded from elements', !found,
          found ? 'the ignored probe button leaked into the element list' : '');
        ignoreSubtreeChecked = true;
      }

      const overlayPresent = await page.evaluate(
        () => !!document.getElementById('playwright-highlight-container'),
      );
      check(`${route.name} @${width}px: no overlay container left behind`, !overlayPresent);

      const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
      check(`${route.name} @${width}px: zero console errors`, realErrors.length === 0,
        realErrors[0] || '');

      const chars = result.text.length;
      const estTokens = Math.round(chars / 4);
      rows.push({
        route: route.name, width, count: result.count, truncated: result.truncated,
        chars, estTokens, ms: Math.round(result.ms * 10) / 10, bonus: route.bonus,
      });

      await page.close();
    }
    await context.close();
  }
  await browser.close();

  check('data-page-agent-ignore scenario ran', ignoreSubtreeChecked);

  // --- print the measured table -------------------------------------------
  console.log('\n=== Phase 0 measured numbers ===\n');
  const header = ['route', 'width', 'count', 'truncated', 'chars', 'est.tokens', 'ms'];
  console.log(header.join('\t'));
  for (const r of rows) {
    console.log([
      r.bonus ? `${r.route}` : r.route, `${r.width}px`, r.count, r.truncated,
      r.chars, r.estTokens, r.ms,
    ].join('\t'));
  }
  console.log('\n(raw JSON, for pasting into the plan doc)\n');
  console.log(JSON.stringify(rows, null, 2));

  if (failures) {
    // process.exitCode, NEVER process.exit(1) here: an immediate exit skips the .finally
    // below, orphaning the dashboard this harness spawned. A later run then finds the port
    // already answering, waits successfully against the STALE server -- old bundle, old
    // data root -- and measures the wrong app while reporting success.
    console.log(`\n${failures} FAILED`);
    process.exitCode = 1;
    return;
  }
  console.log('\nall checks passed');
}

main()
  .catch((err) => { console.error('measure harness failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
