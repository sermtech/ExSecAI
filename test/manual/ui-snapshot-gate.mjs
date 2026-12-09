/**
 * Phase 1 of docs/plans/2026-07-31-page-agent-adoption.md (section 4): the golden UI snapshot
 * gate. Asserts "this route rendered its controls" from the dehydrated element list instead of
 * a marker string, so a control disappearing (a header overflow silently pushing a nav tab
 * off-screen, an unwired button, a route that stopped rendering its toolbar) fails the gate by
 * NAME, while a heading rename or a data-driven count change never does.
 *
 * Boots the dashboard against a fresh temp data root (never D:\ExSecAI-Data -- see CLAUDE.md,
 * its retention sweep destroyed 662 MB of user files in July), seeds one workspace exactly as
 * `page-dehydrate-measure.mjs` does (Phase 0's own harness, copied here on purpose -- the plan
 * requires this gate to "boot its own server on the SAME seed as Phase 0 so data-derived rows
 * are deterministic"), then for the five routes Phase 0 measured -- Dashboard `/`, `/tasks`,
 * `/settings`, `/captures`, and the seeded `/workspaces/:id` -- at 1280px and 390px:
 *   - navigates, waits for the shared nav landmark plus a settle window,
 *   - waits for a STABLE dehydrated element set via `lib/stable-render.mjs#waitForStableElements`,
 *   - compares the normalized element set against a checked-in fixture.
 *
 * `/settings` exceeds the dehydrator's 200-element default cap at both widths (231/235,
 * measured in Phase 0's section 3.1) -- every route here is dehydrated with an explicit high
 * `maxElements` (1000) so the fixture never churns as the cap slices an arbitrary 200.
 *
 * NORMALIZATION (shared with stable-render.mjs, see that file's header for the full reasoning):
 * a control's identity is `tag + label` (aria-label/placeholder/title); free text, ids, dates
 * and counts are dropped. This is deliberately ASYMMETRIC:
 *   - a control PRESENT in the fixture but MISSING from the current run FAILS the gate, and the
 *     report names it (by its normalized key, plus the selector(s) it was last seen at -- a
 *     diagnostic field, never compared for equality, since nth-of-type selectors shift when an
 *     unrelated sibling changes).
 *   - a control present NOW but absent from the fixture prints a NOTICE and does not fail --
 *     legitimate new controls are expected to accumulate; `--update` rewrites the fixture.
 *
 * Each fixture line is one JSON object `{"key":"<tag>|<label>","selector":"<css path>"}` --
 * JSON rather than a hand-delimited format because a label can itself contain arbitrary text
 * (a `title` attribute), including characters a naive delimiter would choose.
 *
 * Usage:
 *   node test/manual/ui-snapshot-gate.mjs                     -- run the gate
 *   node test/manual/ui-snapshot-gate.mjs --update             -- (re)write all fixtures to match
 *                                                                   the current, live tree
 *   node test/manual/ui-snapshot-gate.mjs --mutate-hide-nav=/skills
 *                                                               -- MUTATION DEMO: hides the real
 *                                                                   /skills nav link (via the
 *                                                                   dehydrator's own
 *                                                                   data-page-agent-ignore
 *                                                                   opt-out, applied at runtime,
 *                                                                   no source file touched) on
 *                                                                   every route before
 *                                                                   dehydrating, so the gate
 *                                                                   must fail and name it.
 *   node test/manual/ui-snapshot-gate.mjs --mutate-heading="Renamed Heading"
 *                                                               -- MUTATION DEMO: rewrites the
 *                                                                   first <h1>/<h2> text inside
 *                                                                   <main> on every route before
 *                                                                   dehydrating. Headings are
 *                                                                   non-interactive so the
 *                                                                   dehydrator never lists them
 *                                                                   at all; this proves a pure
 *                                                                   copy edit cannot fail the
 *                                                                   gate, which is the whole
 *                                                                   point of dropping `text`.
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { waitForStableElements, normalizeElement, multisetDiff } from './lib/stable-render.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES_DIR = path.join(CODE_ROOT, 'test', 'manual', 'fixtures', 'ui-snapshots');
const PORT = Number(process.env.SMOKE_PORT || 3992);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const UPDATE = process.argv.includes('--update');
const mutateHideNavArg = process.argv.find((a) => a.startsWith('--mutate-hide-nav='));
const MUTATE_HIDE_NAV = mutateHideNavArg ? mutateHideNavArg.slice('--mutate-hide-nav='.length) : null;
const mutateHeadingArg = process.argv.find((a) => a.startsWith('--mutate-heading='));
const MUTATE_HEADING = mutateHeadingArg ? mutateHeadingArg.slice('--mutate-heading='.length) : null;

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2); // nothing spawned yet, nothing to clean up -- mirrors page-dehydrate-measure.mjs
}

// --- seed a THROWAWAY data root + a throwaway workspace directory, exactly as Phase 0's
//     page-dehydrate-measure.mjs does, so /workspaces/:id is a real deterministic route ---
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ui-snapshot-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-ui-snapshot-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# Phase 1 snapshot workspace\n\nSeeded for the golden UI snapshot gate.\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), '- item one\n- item two\n- item three\n');
fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'snapshot-fixture', version: '0.0.0' }, null, 2));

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
 *  never resolves (see the 2026-07-28 perf entry in CLAUDE.md). */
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

/** MUTATION DEMO 1: hide a real nav link via the dehydrator's own opt-out attribute, applied
 *  at runtime in this page only -- no source file is touched. Returns whether the target
 *  link was found (so the caller can tell a wrong --mutate-hide-nav value from a real miss). */
async function applyHideNavMutation(page, href) {
  return page.evaluate((h) => {
    const el = document.querySelector(`a[href="${h}"]`);
    if (!el) return false;
    el.setAttribute('data-page-agent-ignore', 'true');
    return true;
  }, href);
}

/** MUTATION DEMO 2: rewrite the first heading inside <main>. Headings are non-interactive, so
 *  the dehydrator never lists them -- this is the control case proving the gate survives it. */
async function applyHeadingMutation(page, text) {
  return page.evaluate((t) => {
    const h = document.querySelector('main h1') || document.querySelector('main h2');
    if (!h) return false;
    h.textContent = t;
    return true;
  }, text);
}

function slugFor(routeName) {
  return routeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function rowsFromElements(elements) {
  const rows = elements.map((el) => ({ key: normalizeElement(el), selector: el.selector || '' }));
  rows.sort((a, b) => (a.key === b.key ? a.selector.localeCompare(b.selector) : a.key.localeCompare(b.key)));
  return rows;
}

function writeFixture(fixturePath, rows) {
  fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
  const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  fs.writeFileSync(fixturePath, body);
}

function readFixture(fixturePath) {
  const text = fs.readFileSync(fixturePath, 'utf8');
  return text.split('\n').filter((l) => l.trim().length > 0).map((l) => JSON.parse(l));
}

function groupSelectorsByKey(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.key)) m.set(r.key, []);
    m.get(r.key).push(r.selector);
  }
  return m;
}

/** Compare fixture rows against current rows using the shared multiset-of-keys diff, then
 *  enrich each MISSING key with the selector(s) it was last recorded at -- diagnostic only,
 *  never part of the pass/fail decision (selectors shift when unrelated siblings change). */
function diffAgainstFixture(fixtureRows, currentRows) {
  const { added, removed } = multisetDiff(fixtureRows.map((r) => r.key), currentRows.map((r) => r.key));
  const fixSelByKey = groupSelectorsByKey(fixtureRows);
  const curSelByKey = groupSelectorsByKey(currentRows);
  const removedDetailed = removed.map((entry) => {
    const key = entry.replace(/ \(x\d+\)$/, '');
    const fixSel = fixSelByKey.get(key) || [];
    const curSel = new Set(curSelByKey.get(key) || []);
    const missingSelectors = fixSel.filter((s) => !curSel.has(s));
    const hint = missingSelectors.length
      ? ` -- last seen at: ${missingSelectors.slice(0, 3).map((s) => s || '(no selector, no aria-label/title either)').join(' | ')}`
      : '';
    return `${entry}${hint}`;
  });
  return { added, removed: removedDetailed, hasMissing: removed.length > 0, hasNew: added.length > 0 };
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}`);
  if (UPDATE) console.log('MODE: --update (rewriting fixtures to match the current tree)');
  if (MUTATE_HIDE_NAV) console.log(`MODE: --mutate-hide-nav=${MUTATE_HIDE_NAV} (mutation demo, no source touched)`);
  if (MUTATE_HEADING) console.log(`MODE: --mutate-heading="${MUTATE_HEADING}" (mutation demo, no source touched)`);
  console.log('');

  const workspace = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'phase1-snapshot', directory: wsRoot }),
  })).json();
  check('seeded workspace created', !!workspace?.id, JSON.stringify(workspace));
  if (!workspace?.id) throw new Error('cannot continue without a seeded workspace');

  const routes = [
    { name: 'Dashboard', path: '/' },
    { name: 'Tasks', path: '/tasks' },
    { name: 'Settings', path: '/settings' },
    { name: 'Captures', path: '/captures' },
    { name: 'Workspace', path: `/workspaces/${workspace.id}` },
  ];
  const widths = [1280, 390];

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }

  for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: width >= 1280 ? 800 : 844 } });
    for (const route of routes) {
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

      console.log(`\n${route.name} @${width}px`);
      await gotoAndSettle(page, `${ORIGIN}${route.path}`);

      if (MUTATE_HIDE_NAV) {
        const found = await applyHideNavMutation(page, MUTATE_HIDE_NAV);
        check(`mutation applied: hid nav link ${MUTATE_HIDE_NAV}`, found,
          found ? '' : 'selector matched nothing on this route -- check the --mutate-hide-nav value');
      }
      if (MUTATE_HEADING) {
        const found = await applyHeadingMutation(page, MUTATE_HEADING);
        check('mutation applied: rewrote the first heading', found,
          found ? '' : 'no <h1>/<h2> found inside <main> on this route');
      }

      let stable;
      try {
        stable = await waitForStableElements(page, {
          minCount: 5,
          polls: 3,
          intervalMs: 250,
          timeoutMs: 15000,
          dehydrateOpts: { maxElements: 1000 },
        });
      } catch (err) {
        check(`${route.name} @${width}px: stabilized`, false, err.message);
        await page.close();
        continue;
      }
      const { result } = stable;

      // POSITIVE CONTROL: without this, a white-screen route (nav landmark aside is layout
      // chrome and would still be present) passes every fixture check vacuously by comparing
      // an empty fixture to an empty current set. See page-dehydrate-measure.mjs for the same
      // reasoning stated at length.
      check(`${route.name} @${width}px: dehydrator returned a non-empty page`,
        result.count > 0 && result.text.length > 0,
        `count=${result.count} chars=${result.text.length}`);

      const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
      check(`${route.name} @${width}px: zero console errors`, realErrors.length === 0, realErrors[0] || '');

      const currentRows = rowsFromElements(result.elements);
      const fixturePath = path.join(FIXTURES_DIR, `${slugFor(route.name)}@${width}.txt`);

      if (UPDATE) {
        writeFixture(fixturePath, currentRows);
        check(`${route.name} @${width}px: fixture updated`, true, `${currentRows.length} elements -> ${path.relative(CODE_ROOT, fixturePath)}`);
      } else if (!fs.existsSync(fixturePath)) {
        check(`${route.name} @${width}px: fixture exists`, false,
          `no fixture at ${path.relative(CODE_ROOT, fixturePath)} -- run with --update to create it`);
      } else {
        const fixtureRows = readFixture(fixturePath);
        const diff = diffAgainstFixture(fixtureRows, currentRows);
        check(`${route.name} @${width}px: no control disappeared`, !diff.hasMissing,
          diff.hasMissing ? `MISSING: ${diff.removed.join('; ')}` : '');
        if (diff.hasNew) {
          console.log(`  NOTE  ${route.name} @${width}px: new control(s) not in the fixture (not a failure) -- `
            + `${diff.added.join(', ')} -- run with --update to accept`);
        }
      }

      await page.close();
    }
    await context.close();
  }
  await browser.close();

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : failures + ' FAILURE(S)'}`);
  if (failures) {
    // process.exitCode, NEVER process.exit() mid-run: an immediate exit would skip the
    // .finally below and orphan the server this harness spawned; a later run would then find
    // the port already answering and measure a stale server instead of a fresh one.
    process.exitCode = 1;
  }
}

main()
  .catch((err) => { console.error('ui-snapshot-gate failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
