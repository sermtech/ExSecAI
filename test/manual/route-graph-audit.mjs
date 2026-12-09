/**
 * Phase 2 of docs/plans/2026-07-31-page-agent-adoption.md (section 5): route-graph BFS
 * reachability audit. From `/`, dehydrate, click ONLY nav-classified entries (elements inside
 * the sidebar/bottom-nav containers, see CONTAINER_SELECTORS below), BFS until closure, compare
 * the discovered route set against the STATIC route table parsed from `App.tsx`. A routed path
 * that BFS never reaches is an orphan -- the unrouted-Approvals class of defect (a page that
 * exists, and nothing in the nav can ever lead a user to it).
 *
 * Clicking nav entries IS an action, and it is the ONLY one this harness takes: no other button,
 * link, menu, or form control is ever touched. This is Layer 1 per the plan's section 2 ("Phases
 * 0-2 dispatch no arbitrary actions in the live app... They carry none of the trifecta").
 *
 * CONTAINER_SELECTORS (the small, explicit allowlist the plan requires be stated in-file):
 *   - 'aside[aria-label="Main navigation"]' -- the sidebar (Layout.tsx). Verified by reading the
 *     component: the aria-label lives on the <aside> wrapper, not the inner <nav> -- the same
 *     selector fact page-dehydrate-measure.mjs and ui-snapshot-gate.mjs already depend on. This
 *     also covers the branding "ExSecAI" link to "/" (sits in the aside, outside the inner
 *     <nav>) and the "recent workspaces" sub-links (rendered inside the inner <nav>, only when a
 *     workspace exists -- which is why this harness seeds one, exactly as Phase 0/1 do).
 *   - a bottom-nav container: `div.className` containing the literal substring "fixed bottom-0"
 *     (BottomNav.tsx has no aria-label or test id of its own; this is the SAME heuristic
 *     `test/manual/mobile-layout-gate.mjs`'s own `measure()` already uses to find it, reused
 *     rather than reinvented). Present at <1024px viewports only (BottomNav.tsx renders when
 *     `useIsCompact()` is true) -- since the sidebar is a strict superset of BottomNav's five
 *     links, this harness runs BFS at 1280px only and still reaches everything BottomNav could;
 *     the selector is still named here in case a future route changes that.
 * No other selector is used. A link inside page CONTENT (e.g. VoiceSettingsPanel's
 * "/voice-diagnostics" link, or a task row's "/tasks/:name" link) is deliberately never
 * classified as nav and is never clicked.
 *
 * STATIC ROUTE PARSING: `App.tsx`'s `<Route path="...">` list is regex-parsed as ground truth
 * (see `parseAppRoutes`). Routes with a `:param` or `*` wildcard segment are DYNAMIC -- they are
 * structurally unreachable by a nav-only BFS by design (their concrete URLs are reached through
 * in-page content links: a task row, a ralph-loop row, a workspace card -- never the sidebar) and
 * are reported separately, never gated as orphans. The one exception the app itself carves out is
 * `/workspaces/:id`: the seeded workspace's "recent workspaces" sub-link lives IN the sidebar
 * container, so BFS legitimately reaches one concrete instance of that pattern; this is reported
 * as a bonus, not required for the gate to pass.
 *
 * HIDDEN-BY-CONFIGURATION IS NOT AN ORPHAN: a fresh install ships `hidden_pages:
 * ['/analytics','/agents','/skills']` (scripts/core/default-settings.js) -- those three routes
 * ARE listed in `lib/nav-groups.ts` (so they are legitimately nav-reachable once un-hidden) but
 * `filterNavGroups` removes them from the rendered sidebar by DEFAULT SETTING, not by code
 * defect. This harness fetches `GET /api/settings` and excludes any route in both navGroups and
 * the live `hidden_pages` list from orphan consideration entirely, reporting it in its own
 * labeled section instead. Getting this wrong would make the orphan report lie on every fresh
 * install, which is exactly the class of defect this whole plan exists to catch.
 *
 * ORPHAN BASELINE: `test/manual/fixtures/route-orphans.json`, a REVIEWED list of paths this audit
 * is expected to report as orphaned right now, each with a stated reason (see that file). The
 * gate fails only on REGRESSION: a static, non-hidden route neither reached by BFS nor present in
 * the baseline. A baseline entry that IS reached (an orphan since fixed) prints a notice, not a
 * failure -- symmetric with ui-snapshot-gate.mjs's own asymmetric philosophy, restated here for a
 * different data shape.
 *
 * MUTATION DEMO (the "must actually be watched to fail" requirement): `--mutate-inject-route=/x`
 * appends a synthetic `<Route path="/x" .../>` line to the App.tsx TEXT held in memory (nothing on
 * disk is ever touched) before it is parsed as static truth. BFS still runs against the REAL,
 * unmodified app, so it can never reach `/x`; the new path is not in navGroups and not in the
 * baseline, so the gate must report it as a NEW orphan and fail. Nothing to "restore" afterward:
 * the mutation lived only in this process's memory for one run.
 *
 * Usage:
 *   node test/manual/route-graph-audit.mjs
 *   node test/manual/route-graph-audit.mjs --update                    (rewrite the baseline to
 *                                                                        match the current findings)
 *   node test/manual/route-graph-audit.mjs --mutate-inject-route=/scratch-orphan-demo
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT_SRC = path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'src');
const FIXTURES_DIR = path.join(CODE_ROOT, 'test', 'manual', 'fixtures');
const ORPHANS_FIXTURE = path.join(FIXTURES_DIR, 'route-orphans.json');
const PORT = Number(process.env.SMOKE_PORT || 3993);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const UPDATE = process.argv.includes('--update');
const mutateArg = process.argv.find((a) => a.startsWith('--mutate-inject-route='));
const MUTATE_INJECT_ROUTE = mutateArg ? mutateArg.slice('--mutate-inject-route='.length) : null;

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

// --- static truth: parse App.tsx's <Route path="..."> list -----------------
function parseAppRoutes(source) {
  const paths = [];
  const re = /<Route\s+path="([^"]+)"/g;
  let m;
  while ((m = re.exec(source))) paths.push(m[1]);
  return paths;
}

function isDynamic(routePath) {
  return routePath.includes(':') || routePath.includes('*');
}

// Turns "/workspaces/:id" into a matcher: does a concrete visited path fit the pattern?
function dynamicMatches(pattern, concrete) {
  const pSegs = pattern.split('/').filter(Boolean);
  const cSegs = concrete.split('/').filter(Boolean);
  if (pattern.endsWith('/*')) {
    const prefix = pSegs.slice(0, -1);
    return prefix.every((seg, i) => cSegs[i] === seg) && cSegs.length >= prefix.length;
  }
  if (pSegs.length !== cSegs.length) return false;
  return pSegs.every((seg, i) => seg.startsWith(':') || seg === cSegs[i]);
}

// --- static truth: parse nav-groups.ts's `to: '...'` list -------------------
function parseNavGroupPaths(source) {
  // Scoped to the navGroups array literal only (stops at "export const allPages") so a `to:`
  // appearing anywhere else in the file (there is none today) could never leak in.
  const endIdx = source.indexOf('export const allPages');
  const scoped = endIdx > -1 ? source.slice(0, endIdx) : source;
  const paths = [];
  const re = /to:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(scoped))) paths.push(m[1]);
  return paths;
}

const appRoutesSource = fs.readFileSync(path.join(CLIENT_SRC, 'App.tsx'), 'utf8');
const navGroupsSource = fs.readFileSync(path.join(CLIENT_SRC, 'lib', 'nav-groups.ts'), 'utf8');
const navGroupPaths = new Set(parseNavGroupPaths(navGroupsSource));

let effectiveAppRoutesSource = appRoutesSource;
if (MUTATE_INJECT_ROUTE) {
  effectiveAppRoutesSource += `\n<Route path="${MUTATE_INJECT_ROUTE}" element={page(DashboardPage)} />\n`;
}
const allRoutePaths = parseAppRoutes(effectiveAppRoutesSource);
const staticRoutePaths = allRoutePaths.filter((p) => !isDynamic(p));
const dynamicRoutePaths = allRoutePaths.filter(isDynamic);

// --- seed a THROWAWAY data root + a throwaway workspace directory, exactly as Phase 0/1 do -----
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-route-graph-data-'));
const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-route-graph-ws-'));
fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
fs.writeFileSync(path.join(wsRoot, 'README.md'), '# Phase 2 route-graph workspace\n\nSeeded for the route-graph BFS audit.\n');
fs.writeFileSync(path.join(wsRoot, 'docs', 'notes.md'), '- item one\n- item two\n');
fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'route-graph-fixture', version: '0.0.0' }, null, 2));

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

/** Collect { href, label } pairs for every same-origin <a href> inside the allowlisted nav
 *  containers, on the CURRENT page. Plain DOM query, not the dehydrator -- the dehydrator's
 *  serializer (src/lib/dehydrate.ts) deliberately does not carry `href` (see its own header:
 *  the bridge's element record never did either), so a separate, narrowly-scoped extraction is
 *  the honest way to build a route graph, while the actual traversal step (below) still performs
 *  a real Playwright `.click()` on those same elements -- never a `page.goto()` bypass. */
async function collectNavLinks(page) {
  return page.evaluate(() => {
    const CONTAINER_SELECTORS = [
      'aside[aria-label="Main navigation"]',
    ];
    const containers = [];
    for (const sel of CONTAINER_SELECTORS) containers.push(...document.querySelectorAll(sel));
    // Bottom-nav heuristic, mirrored from test/manual/mobile-layout-gate.mjs's own `measure()`:
    // no aria-label of its own, so match on the literal class substring it renders with.
    for (const el of document.querySelectorAll('div')) {
      if (String(el.className || '').includes('fixed bottom-0')) containers.push(el);
    }
    const out = [];
    const seen = new Set();
    for (const container of containers) {
      for (const a of container.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') || '';
        if (!href.startsWith('/')) continue; // same-origin, app-relative only
        const label = (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        const key = href + '|' + label;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ href, label });
      }
    }
    return out;
  });
}

function normalizePath(p) {
  const noQuery = p.split('?')[0].split('#')[0];
  if (noQuery.length > 1 && noQuery.endsWith('/')) return noQuery.slice(0, -1);
  return noQuery || '/';
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\nworkspace ${wsRoot}`);
  if (UPDATE) console.log('MODE: --update (rewriting the orphan baseline to match current findings)');
  if (MUTATE_INJECT_ROUTE) console.log(`MODE: --mutate-inject-route=${MUTATE_INJECT_ROUTE} (in-memory only, nothing on disk touched)`);
  console.log('');

  const workspace = await (await fetch(`${ORIGIN}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'phase2-route-graph', directory: wsRoot }),
  })).json();
  check('seeded workspace created', !!workspace?.id, JSON.stringify(workspace));
  if (!workspace?.id) throw new Error('cannot continue without a seeded workspace');

  const settings = await (await fetch(`${ORIGIN}/api/settings`)).json();
  const hiddenPages = new Set(settings?.hidden_pages ?? []);
  console.log(`live hidden_pages: [${[...hiddenPages].join(', ') || '(none)'}]`);

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

  await gotoAndSettle(page, `${ORIGIN}/`);

  // POSITIVE CONTROL: the dehydrator must see a real, non-empty page before this harness trusts
  // anything else it measures -- the same discipline every other Phase 0/1 harness applies.
  const initialDehydrate = await page.evaluate(() => window.__exsecaiDehydrate());
  check('dehydrator returned a non-empty page at "/"',
    initialDehydrate.count > 0 && initialDehydrate.text.length > 0,
    `count=${initialDehydrate.count} chars=${initialDehydrate.text.length}`);

  // --- BFS: click every unvisited nav-classified link, from wherever it currently appears ------
  const visited = new Set([normalizePath('/')]);
  const edges = [];
  let clickedSomething = true;
  let guard = 0;
  while (clickedSomething && guard < 200) {
    guard += 1;
    clickedSomething = false;
    const links = await collectNavLinks(page);
    for (const { href, label } of links) {
      const target = normalizePath(href);
      if (visited.has(target)) continue;
      const from = normalizePath(new URL(page.url()).pathname);
      try {
        await page.locator(`a[href="${href}"]`).first().click();
      } catch (err) {
        check(`click nav link "${label}" (${href})`, false, err.message.split('\n')[0]);
        continue;
      }
      await page.waitForTimeout(400);
      const landed = normalizePath(new URL(page.url()).pathname);
      edges.push({ from, to: landed, label });
      visited.add(landed);
      clickedSomething = true;
      break; // re-collect after every click: the DOM may have changed (e.g. new sub-links appear)
    }
  }
  check('BFS terminated (did not hit the safety guard)', guard < 200, `iterations=${guard}`);

  const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
  check('zero console errors across the whole BFS', realErrors.length === 0, realErrors[0] || '');

  await context.close();
  await browser.close();

  console.log(`\n=== route graph (${edges.length} edges, ${visited.size} distinct paths visited) ===`);
  for (const e of edges) console.log(`  ${e.from}  --[${e.label}]-->  ${e.to}`);
  console.log(`\nvisited: ${[...visited].sort().join(', ')}`);

  // --- classify every static route --------------------------------------------------------------
  const configHidden = [];
  const trueOrphans = [];
  const realBugs = []; // in navGroups, NOT hidden, but BFS failed to reach it -- should never happen
  for (const route of new Set(staticRoutePaths)) {
    const norm = normalizePath(route);
    if (visited.has(norm)) continue;
    const inNav = navGroupPaths.has(route) || navGroupPaths.has(norm);
    if (inNav && hiddenPages.has(route)) { configHidden.push(route); continue; }
    if (inNav) { realBugs.push(route); continue; }
    trueOrphans.push(route);
  }

  console.log(`\nhidden by configuration (not gated, not a defect): ${configHidden.join(', ') || '(none)'}`);

  const dynamicReport = dynamicRoutePaths.map((pattern) => {
    const matched = [...visited].find((v) => dynamicMatches(pattern, v));
    return { pattern, reached: !!matched, via: matched || null };
  });
  console.log('\ndynamic routes (excluded from orphan gating by design -- reached via in-page content links, not the sidebar):');
  for (const d of dynamicReport) console.log(`  ${d.pattern}  ${d.reached ? `reached (bonus, via ${d.via})` : 'not reached by nav BFS (expected)'}`);

  const orphanCandidates = [...trueOrphans, ...realBugs].sort();
  console.log(`\norphan candidates this run: ${orphanCandidates.join(', ') || '(none)'}`);
  if (realBugs.length) {
    console.log(`  ** ${realBugs.length} of these ARE in navGroups and are NOT hidden by settings -- BFS should have reached them. This is a genuine finding, not an expected/documented gap.`);
  }

  // --- compare against the reviewed baseline ------------------------------------------------------
  if (UPDATE) {
    fs.mkdirSync(FIXTURES_DIR, { recursive: true });
    const baseline = orphanCandidates.map((p) => ({
      path: p,
      reason: realBugs.includes(p) ? 'UNREVIEWED -- BFS could not reach a non-hidden navGroups route; investigate before trusting this baseline entry' : 'routed but not present in lib/nav-groups.ts',
    }));
    fs.writeFileSync(ORPHANS_FIXTURE, JSON.stringify(baseline, null, 2) + '\n');
    check('orphan baseline updated', true, `${baseline.length} entries -> ${path.relative(CODE_ROOT, ORPHANS_FIXTURE)}`);
  } else if (!fs.existsSync(ORPHANS_FIXTURE)) {
    check('orphan baseline exists', false, `no fixture at ${path.relative(CODE_ROOT, ORPHANS_FIXTURE)} -- run with --update to create it`);
  } else {
    const baseline = JSON.parse(fs.readFileSync(ORPHANS_FIXTURE, 'utf8'));
    const baselinePaths = new Set(baseline.map((b) => b.path));
    const newOrphans = orphanCandidates.filter((p) => !baselinePaths.has(p));
    const fixedOrphans = [...baselinePaths].filter((p) => !orphanCandidates.includes(p));
    check('no NEW orphan beyond the reviewed baseline', newOrphans.length === 0,
      newOrphans.length ? `NEW: ${newOrphans.join(', ')}` : '');
    if (fixedOrphans.length) {
      console.log(`  NOTE  baseline entr${fixedOrphans.length === 1 ? 'y is' : 'ies are'} now reachable (not a failure) -- ${fixedOrphans.join(', ')} -- run with --update to accept`);
    }
  }

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : failures + ' FAILURE(S)'}`);
  if (failures) {
    // process.exitCode, NEVER process.exit() mid-run -- see page-dehydrate-measure.mjs's own
    // comment; an immediate exit would skip the .finally below and orphan the spawned server.
    process.exitCode = 1;
  }
}

main()
  .catch((err) => { console.error('route-graph-audit failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
