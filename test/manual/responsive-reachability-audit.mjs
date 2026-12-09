/**
 * Phase 2 of docs/plans/2026-07-31-page-agent-adoption.md (section 5): responsive reachability
 * audit. Per route, dehydrate at 1280px and 390px, key elements by the SHARED normalized identity
 * (`normalizeElement` from `test/manual/lib/stable-render.mjs` -- reused, not reinvented, exactly
 * as the plan requires and as Phase 1's own header already argues for), diff. A control present
 * at 1280 and absent at 390 must be matched by a mobile alternate recorded in
 * `test/manual/fixtures/mobile-alternates.json`, or it is reported as a REGRESSION.
 *
 * THIS IS REACHABILITY, NOT GEOMETRY. `test/manual/mobile-layout-gate.mjs` already gates G1-G5
 * (sideways scroll, nav-tab fit, tap-target size, clipped content, 44x44 hit areas) against real
 * pixel measurements -- that file is NOT touched or duplicated here. This audit answers a
 * different question: does the dehydrated, INTERACTIVE element set at 390px still contain
 * everything it did at 1280px? A control that Tailwind hides completely below `sm` (`hidden
 * sm:flex`, as opposed to `hidden sm:flex` degrading only its LABEL) never shows up as a geometry
 * failure -- there is no box to measure -- but it vanishes from the dehydrated set entirely,
 * which is exactly the class of defect this audit exists to catch.
 *
 * `mobile-alternates.json` is the REVIEWED BASELINE (same role `route-orphans.json` plays for
 * route-graph-audit.mjs): each entry names a normalized key, the route(s) it applies to ('*' for
 * every route), and WHY its disappearance at 390px is accounted for -- an icon-only header
 * variant, a BottomNav/ActionSheet equivalent, or (see the findings this run actually produced)
 * the honest fact that the control is only reachable by navigating to a DIFFERENT page on a
 * phone. A missing-at-390 control with no matching entry FAILS the gate by name.
 *
 * Usage:
 *   node test/manual/responsive-reachability-audit.mjs
 *   node test/manual/responsive-reachability-audit.mjs --update   (append an UNREVIEWED entry
 *                                                                   for every currently-unmapped
 *                                                                   finding -- always hand-edit
 *                                                                   the resulting reason/entry
 *                                                                   before trusting it as a real
 *                                                                   baseline; --update never
 *                                                                   removes an existing entry)
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { normalizeElement } from './lib/stable-render.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES_DIR = path.join(CODE_ROOT, 'test', 'manual', 'fixtures');
const ALTERNATES_FIXTURE = path.join(FIXTURES_DIR, 'mobile-alternates.json');
const PORT = Number(process.env.SMOKE_PORT || 3994);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const UPDATE = process.argv.includes('--update');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

// --- seed a THROWAWAY data root + a throwaway workspace directory, exactly as Phase 0/1 do -----
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-responsive-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-responsive-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# Phase 2 responsive-reachability workspace\n\nSeeded for the 1280/390 reachability diff.\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), '- item one\n- item two\n');
fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'responsive-fixture', version: '0.0.0' }, null, 2));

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

async function settle(page) {
  await page.locator('aside[aria-label="Main navigation"]').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(1000);
}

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

function slugFor(routeName) {
  return routeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function loadAlternates() {
  if (!fs.existsSync(ALTERNATES_FIXTURE)) return [];
  return JSON.parse(fs.readFileSync(ALTERNATES_FIXTURE, 'utf8'));
}

function isMapped(alternates, routeSlug, key) {
  return alternates.some((a) => a.key === key && (a.route === '*' || a.route === routeSlug));
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}`);
  if (UPDATE) console.log('MODE: --update (appending UNREVIEWED entries for unmapped findings -- hand-review before trusting)');
  console.log('');

  const workspace = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'phase2-responsive', directory: wsRoot }),
  })).json();
  check('seeded workspace created', !!workspace?.id, JSON.stringify(workspace));
  if (!workspace?.id) throw new Error('cannot continue without a seeded workspace');

  // Same five routes Phase 0 measured and Phase 1 snapshotted -- consistency across the whole
  // plan's harnesses, not a new selection.
  const routes = [
    { name: 'Dashboard', path: '/' },
    { name: 'Tasks', path: '/tasks' },
    { name: 'Settings', path: '/settings' },
    { name: 'Captures', path: '/captures' },
    { name: 'Workspace', path: `/workspaces/${workspace.id}` },
  ];

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }

  const alternates = loadAlternates();
  const newlyUnmapped = []; // { key, route, selector } accumulated for --update

  for (const route of routes) {
    console.log(`\n${route.name}`);
    const widthResults = {};
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: width >= 1280 ? 800 : 844 } });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

      await gotoAndSettle(page, `${ORIGIN}${route.path}`);
      await page.waitForTimeout(500); // one settle beat past the nav landmark, matching Phase 0/1
      const result = await page.evaluate(() => window.__exsecaiDehydrate({ maxElements: 1000 }));

      // POSITIVE CONTROL -- without this a white-screen route at either width passes every
      // later check vacuously (an empty set diffed against an empty set has no removals).
      check(`${route.name} @${width}px: dehydrator returned a non-empty page`,
        result.count > 0 && result.text.length > 0,
        `count=${result.count} chars=${result.text.length}`);

      const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
      check(`${route.name} @${width}px: zero console errors`, realErrors.length === 0, realErrors[0] || '');

      const byKey = new Map();
      for (const el of result.elements) {
        const key = normalizeElement(el);
        if (!byKey.has(key)) byKey.set(key, el);
      }
      widthResults[width] = byKey;

      await page.close();
      await context.close();
    }

    const wide = widthResults[1280];
    const narrow = widthResults[390];
    const routeSlug = slugFor(route.name);
    const missingAt390 = [...wide.keys()].filter((k) => !narrow.has(k));
    const newAt390 = [...narrow.keys()].filter((k) => !wide.has(k));

    console.log(`  present @1280: ${wide.size}  present @390: ${narrow.size}`);
    if (newAt390.length) {
      console.log(`  NOTE  new-only-at-390 (not gated, e.g. a mobile hamburger/menu): ${newAt390.join(', ')}`);
    }

    let unmappedCount = 0;
    for (const key of missingAt390) {
      const mapped = isMapped(alternates, routeSlug, key);
      if (mapped) {
        console.log(`  OK    accounted for: ${key}`);
      } else {
        unmappedCount += 1;
        const el = wide.get(key);
        console.log(`  MISSING @390, no mapped alternate: ${key}  (selector: ${el?.selector || '(none)'})`);
        newlyUnmapped.push({ key, route: routeSlug, selector: el?.selector || '' });
      }
    }
    check(`${route.name}: no unmapped control disappears between 1280px and 390px`, unmappedCount === 0,
      unmappedCount ? `${unmappedCount} unmapped (see MISSING lines above)` : '');
  }

  await browser.close();

  if (UPDATE && newlyUnmapped.length) {
    fs.mkdirSync(FIXTURES_DIR, { recursive: true });
    const existing = loadAlternates();
    const merged = existing.slice();
    for (const entry of newlyUnmapped) {
      if (isMapped(merged, entry.route, entry.key)) continue;
      merged.push({
        key: entry.key,
        route: entry.route,
        reason: 'UNREVIEWED -- --update recorded this as missing at 390px with no known alternate; '
          + `last seen at ${entry.selector || '(no selector)'}. Replace this reason once triaged.`,
      });
    }
    fs.writeFileSync(ALTERNATES_FIXTURE, JSON.stringify(merged, null, 2) + '\n');
    console.log(`\n--update wrote ${merged.length - existing.length} new entr${merged.length - existing.length === 1 ? 'y' : 'ies'} to ${path.relative(CODE_ROOT, ALTERNATES_FIXTURE)} (UNREVIEWED -- hand-edit before trusting as a real baseline)`);
  } else if (!fs.existsSync(ALTERNATES_FIXTURE)) {
    console.log(`\n(no ${path.relative(CODE_ROOT, ALTERNATES_FIXTURE)} yet -- run with --update to create a first draft, then review it by hand)`);
  }

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : failures + ' FAILURE(S)'}`);
  if (failures) {
    // process.exitCode, NEVER process.exit() mid-run -- see page-dehydrate-measure.mjs's own
    // comment; an immediate exit would skip the .finally below and orphan the spawned server.
    process.exitCode = 1;
  }
}

main()
  .catch((err) => { console.error('responsive-reachability-audit failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
