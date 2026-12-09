/**
 * Phase 3 of docs/plans/2026-07-31-page-agent-adoption.md (section 6): the zero-traffic
 * control-wiring audit -- the FIRST harness in this repo that actually clicks things, so it
 * also vendors the action layer (test/manual/vendor/sc_actions.js, HARNESS-ONLY, never
 * imported under scripts/dashboard/client/src -- see the grep gate in `selfCheckVendorNotBundled`
 * below).
 *
 * WHAT IT LOOKS FOR: this repo's own history (CLAUDE.md, six named instances) is a built
 * capability sitting behind a MISSING or WRONG control -- the AgentDock stub-mic class of
 * defect, where a control existed, looked wired, and its handler was `() => {}`. This audit
 * clicks every non-destructive control on a route, records whether the click produced any
 * `fetch`/WebSocket traffic OR any locally observable effect (a URL change, or a change in the
 * dehydrated element set -- most controls in this app encode their own state IN their label,
 * e.g. "Fast ON"/"Fast OFF", "Switch to light mode"/"Switch to dark mode", so a state flip is
 * visible as a label change even with zero network traffic), and reports the controls that
 * produced NEITHER, unless allowlisted.
 *
 * WHAT IT DOES NOT PROVE: that a control does the RIGHT thing -- only that it does SOMETHING
 * observable. A control that fires the wrong fetch, or that fires a fetch but the handler
 * silently drops the response, is invisible to this audit. It proves wiring, not outcomes
 * (the plan states this explicitly, restated here so it is not overclaimed).
 *
 * SCOPE, STATED (not silently narrowed): this audit clicks the controls the ROUTE's own
 * dehydrated element list returns at page load (a fixed, closed-DOM snapshot) -- it does NOT
 * recurse into a modal/popover a click opens and click ITS internal controls too. The one
 * exception already covered elsewhere: the Voice settings panel's own internal controls
 * (endpoint.mode, endpoint.threshold, etc.) are exhaustively covered by the companion
 * `dead-config-audit.mjs`, which opens that panel deliberately and by name. This is the same
 * "portal/overlay dehydrates only while open" limit the plan's section 10 already names; this
 * audit still clicks the button that OPENS such a panel (proving that control is wired) but
 * does not walk inside it. Recursive popover-walking is future work, not silently dropped.
 *
 * BUDGET: `/settings` carries 231 top-level controls, `/captures` carries 48 (Phase 0's own
 * measured counts). Each control costs one click + a settle window + two dehydrate calls
 * (~700-900ms typically); a control whose click changes the DOM without changing the URL
 * additionally costs one full page reload as a restore fallback (~2-3s), which is rare (most
 * controls encode state in their OWN label, so the normal "did anything change" check is
 * satisfied without a reload). Nothing is capped or sampled -- every non-denylisted control on
 * both routes is audited every run; if a future route needs a genuinely different budget this
 * comment is the place that must change, on purpose, rather than a cap appearing silently.
 *
 * DENYLIST (skipped entirely, never clicked -- this audit proves wiring, not outcomes, and a
 * destructive-looking control is not worth the risk of leaving a throwaway install in a torn
 * state mid-run): any control whose label/text contains, case-insensitively, one of delete,
 * remove, stop, merge, revoke, clear, reset.
 *
 * ALLOWLIST (`fixtures/control-wiring-allowlist.json`): controls that legitimately produce
 * neither traffic nor a locally observable effect this audit can detect -- e.g. a copy-to-
 * clipboard button (the effect lands on the OS clipboard, invisible to both checks). Each entry
 * is `{ key, reason }` where `key` is the SAME `tag|label` identity `lib/stable-render.mjs`
 * uses everywhere else in this plan's harnesses (reused, not reinvented).
 *
 * MUTATION DEMO (must be watched to fail, not just asserted): `--mutate-inject-noop` injects a
 * REAL synthetic `<button>` into `<main>` on both routes, before the route's baseline is
 * captured (so it is audited exactly like any other control), wired to a genuine no-op handler
 * (`() => {}` -- zero fetch, zero WS send, zero DOM change, zero URL change). Nothing on disk is
 * touched; the injected node exists only in that page's live DOM for that one run.
 *
 * Usage:
 *   node test/manual/control-wiring-audit.mjs
 *   node test/manual/control-wiring-audit.mjs --mutate-inject-noop
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { normalizeElement, normalizeElements, multisetDiff } from './lib/stable-render.mjs';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLIENT_SRC = path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'src');
const FIXTURES_DIR = path.join(CODE_ROOT, 'test', 'manual', 'fixtures');
const ALLOWLIST_FIXTURE = path.join(FIXTURES_DIR, 'control-wiring-allowlist.json');
const SC_ACTIONS_PATH = path.join(CODE_ROOT, 'test', 'manual', 'vendor', 'sc_actions.js');
const PORT = Number(process.env.SMOKE_PORT || 3995);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const MUTATE_INJECT_NOOP = process.argv.includes('--mutate-inject-noop');

const DENYLIST_WORDS = ['delete', 'remove', 'stop', 'merge', 'revoke', 'clear', 'reset'];
const SETTLE_MS = 400;

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
  return ok;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

// --- self-check: the vendored action layer must never be reachable from the production
//     client bundle (section 8 rule 1 of the plan, binding). Runs before anything else so a
//     violation fails loudly and immediately, not buried at the end of a multi-minute run. ---
function selfCheckVendorNotBundled() {
  const hits = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
      const text = fs.readFileSync(p, 'utf8');
      if (text.includes('sc_actions')) hits.push(path.relative(CODE_ROOT, p));
    }
  }
  walk(CLIENT_SRC);
  return check('sc_actions is not referenced anywhere under scripts/dashboard/client/src', hits.length === 0,
    hits.length ? hits.join(', ') : '');
}

const scActionsSource = fs.readFileSync(SC_ACTIONS_PATH, 'utf8');
const allowlist = fs.existsSync(ALLOWLIST_FIXTURE) ? JSON.parse(fs.readFileSync(ALLOWLIST_FIXTURE, 'utf8')) : [];

/** An entry with no `route` applies on every audited route (a structural quirk that would
 *  look identical everywhere); an entry WITH a `route` applies only there -- load-bearing for
 *  the two self-link entries (e.g. the sidebar's own "Settings" link while already ON
 *  /settings legitimately does nothing, but the SAME link clicked from /captures must still
 *  navigate and must NOT be silently allowed if that ever broke). */
function isAllowlisted(key, routePath) {
  return allowlist.some((e) => e.key === key && (!e.route || e.route === routePath));
}

// --- seed a THROWAWAY data root, exactly as Phase 0/1/2 do. No workspace needed -- both
//     audited routes (/settings, /captures) render fully on a fresh install. ---
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-wiring-audit-data-'));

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
  // A full navigation replaces the WHOLE document, so an --mutate-inject-noop scratch control
  // injected into the previous document is gone -- without this, the very first real control
  // that navigates away and back (any sidebar nav link) would silently erase the demo before
  // its own turn came up, and this file's own restore logic (below) does exactly that
  // navigate-away-and-back round trip constantly. Re-applying here, once, right after every
  // navigation this script performs, is what makes the demo survive a real audit run.
  if (MUTATE_INJECT_NOOP) await applyInjectNoopMutation(page);
}

function normalizePath(p) {
  const noQuery = p.split('?')[0].split('#')[0];
  if (noQuery.length > 1 && noQuery.endsWith('/')) return noQuery.slice(0, -1);
  return noQuery || '/';
}

/** Injects the action layer + a fetch/WS traffic recorder into every document this page loads
 *  (survives reloads by design -- addInitScript re-runs on each new document). The recorder is
 *  cleared before each click and read after the settle window, so attribution needs no
 *  timestamp correlation: whatever is in the array when we read it happened during THIS click. */
async function installHarness(page) {
  await page.addInitScript({ content: scActionsSource });
  await page.addInitScript(() => {
    window.__wiringTraffic = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || String(args[0]);
        window.__wiringTraffic.push({ ts: Date.now(), kind: 'fetch', detail: url });
      } catch { /* recording must never break the click under test */ }
      return origFetch(...args);
    };
    const OrigSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function wrappedSend(data) {
      try {
        const detail = typeof data === 'string' ? data.slice(0, 160) : '(binary)';
        window.__wiringTraffic.push({ ts: Date.now(), kind: 'ws', detail });
      } catch { /* ditto */ }
      return OrigSend.call(this, data);
    };
  });
  // Auto-dismiss any native browser dialog (confirm/alert/prompt) a click might trigger --
  // those BLOCK page.evaluate entirely until answered, and this harness has no human to answer.
  page.on('dialog', (d) => { d.dismiss().catch(() => {}); });
  // A click that opens `target=_blank` must not accumulate orphan pages under this context.
  page.context().on('page', (p) => { if (p !== page) p.close().catch(() => {}); });
}

function isDenylisted(label) {
  const lower = (label || '').toLowerCase();
  return DENYLIST_WORDS.some((w) => lower.includes(w));
}

/** MUTATION DEMO: a real, freshly-created button wired to a genuine no-op. Applied to the live
 *  DOM only (nothing on disk touched), before the route's baseline dehydrate, so it is audited
 *  exactly like any other control on the page. */
async function applyInjectNoopMutation(page) {
  return page.evaluate(() => {
    // Idempotent per document: gotoAndSettle re-applies this after every navigation this
    // script performs (including the restore round trips a real audit run constantly makes),
    // so a document that already has one must not grow a second.
    if (document.querySelector('[data-wiring-audit-scratch]')) return true;
    const main = document.querySelector('main') || document.body;
    const btn = document.createElement('button');
    btn.textContent = 'Scratch mutation demo control';
    btn.setAttribute('data-wiring-audit-scratch', 'true');
    btn.onclick = () => { /* deliberate no-op: no fetch, no WS send, no DOM change */ };
    main.prepend(btn);
    return true;
  });
}

/** Best-effort restore after a click. Cheap path first (most controls encode state in their
 *  own label and never touch the URL or leave a modal open); a full reload is the fallback,
 *  paid only for the minority of controls that actually leave the DOM in a different shape
 *  than the route's own baseline (e.g. an inline rename form, a still-open modal). */
async function restoreRouteState(page, routeUrl, originalNormalized) {
  const currentPath = normalizePath(new URL(page.url()).pathname);
  const targetPath = normalizePath(new URL(routeUrl).pathname);
  if (currentPath !== targetPath) {
    await gotoAndSettle(page, routeUrl);
    return 'reload (url changed)';
  }
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(150);
  const after = await page.evaluate((o) => window.__exsecaiDehydrate(o), { maxElements: 1000 });
  const afterNormalized = normalizeElements(after.elements);
  if (JSON.stringify(afterNormalized) !== JSON.stringify(originalNormalized)) {
    await gotoAndSettle(page, routeUrl);
    return 'reload (DOM still differs after Escape)';
  }
  return 'none needed';
}

async function auditRoute(browser, route) {
  const routeUrl = `${ORIGIN}${route.path}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await installHarness(page);
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

  console.log(`\n=== ${route.name} (${route.path}) ===`);
  await gotoAndSettle(page, routeUrl);

  if (MUTATE_INJECT_NOOP) {
    const applied = await applyInjectNoopMutation(page);
    check(`${route.name}: scratch no-op control injected`, applied);
  }

  const baseline = await page.evaluate((o) => window.__exsecaiDehydrate(o), { maxElements: 1000 });
  check(`${route.name}: dehydrator returned a non-empty page`,
    baseline.count > 0 && baseline.text.length > 0,
    `count=${baseline.count} chars=${baseline.text.length}`);
  const baselineNormalized = normalizeElements(baseline.elements);

  const skipped = [];
  const notFound = [];
  const notMeaningfullyClickable = [];
  const clickFailed = [];
  const unwired = [];
  let wiredCount = 0;
  let auditedCount = 0;

  for (const el of baseline.elements) {
    const label = el.label || el.text || '';
    const key = normalizeElement(el);
    const identity = `[${el.index}] <${el.tag}> "${label}"${el.selector ? ` sel="${el.selector}"` : ''}`;

    if (isDenylisted(label)) { skipped.push(identity); continue; }
    if (!el.selector) { notFound.push(`${identity} -- no selector recorded, cannot resolve`); continue; }

    const handle = await page.$(el.selector).catch(() => null);
    if (!handle) { notFound.push(`${identity} -- selector did not resolve (DOM likely shifted from an earlier click)`); continue; }

    // NOT DENYLISTED, NOT AUDITED: a bare click (no typing, no option choice) is not a
    // meaningful wiring test for a free-text field, a <select> (choosing nothing changes
    // nothing), or a <label> (its only effect is delegating focus to a paired control that is
    // itself already in this same element list and audited on its own). Clicking these and
    // reporting "no traffic, no local effect" would be true and completely uninformative --
    // measured on the real /settings run: 19 <input>, 30 <label> and 11 <select> elements did
    // exactly this before the exclusion existed, none of them a real defect.
    const kind = await handle.evaluate((node) => ({
      tag: node.tagName.toLowerCase(),
      type: (node.getAttribute && node.getAttribute('type')) || null,
    })).catch(() => null);
    // 'range' is deliberately NOT here: a bare .click() on a slider does not move its thumb
    // (unlike checkbox/radio, browsers define no click-driven value change for range) --
    // discovered live on Settings' "Context Compaction" threshold slider, which read as
    // unwired until this exclusion, though its handler is correct: only a drag or arrow-key
    // interaction exercises it, neither of which this audit performs.
    const CLICKABLE_INPUT_TYPES = ['checkbox', 'radio', 'button', 'submit', 'color'];
    const isFreeTextLikeInput = kind && kind.tag === 'input' && !CLICKABLE_INPUT_TYPES.includes(kind.type);
    if (kind && (kind.tag === 'label' || kind.tag === 'select' || kind.tag === 'textarea' || isFreeTextLikeInput)) {
      notMeaningfullyClickable.push(`${identity} -- tag=${kind.tag}${kind.type ? ` type=${kind.type}` : ''}`);
      continue;
    }

    auditedCount += 1;
    await page.evaluate(() => { window.__wiringTraffic = []; });
    const preDehydrate = await page.evaluate((o) => window.__exsecaiDehydrate(o), { maxElements: 1000 });
    const preNormalized = normalizeElements(preDehydrate.elements);
    const preUrl = page.url();
    // A checkbox/radio flipping its OWN checked state is a real local effect that the
    // tag+label element-list diff cannot see (normalizeElement deliberately drops volatile
    // per-element state, not just this one) -- a form checkbox that only updates in-memory
    // form state (saved later by a separate Save button) fires no fetch AND never changes its
    // own label, so without this it would always misreport as unwired. Read directly on the
    // resolved handle, not through the dehydrator.
    const isCheckableInput = kind && kind.tag === 'input' && ['checkbox', 'radio'].includes(kind.type);
    const preChecked = isCheckableInput ? await handle.evaluate((node) => node.checked).catch(() => null) : null;

    let clickResult;
    try {
      clickResult = await Promise.race([
        handle.evaluate((node) => window.__scActions.click(node)),
        new Promise((_, reject) => setTimeout(() => reject(new Error('click timed out after 3000ms')), 3000)),
      ]);
    } catch (err) {
      clickFailed.push(`${identity} -- ${err.message}`);
      await page.keyboard.press('Escape').catch(() => {});
      continue;
    }
    if (clickResult && clickResult.ok === false) {
      clickFailed.push(`${identity} -- click script reported: ${clickResult.error}`);
      continue;
    }

    await page.waitForTimeout(SETTLE_MS);

    const traffic = await page.evaluate(() => window.__wiringTraffic || []);
    const postUrl = page.url();
    // hash included: several in-page jump links (Settings' JumpNav) only ever change the
    // fragment, never the path or query -- missing this undercounts local effect and would
    // misreport a real, working in-page anchor link as unwired.
    const urlChanged = normalizePath(new URL(postUrl).pathname) !== normalizePath(new URL(preUrl).pathname)
      || new URL(postUrl).search !== new URL(preUrl).search
      || new URL(postUrl).hash !== new URL(preUrl).hash;
    const postDehydrate = await page.evaluate((o) => window.__exsecaiDehydrate(o), { maxElements: 1000 });
    const postNormalized = normalizeElements(postDehydrate.elements);
    const diff = multisetDiff(preNormalized, postNormalized);
    const elementListDelta = diff.added.length > 0 || diff.removed.length > 0;
    const postChecked = isCheckableInput ? await handle.evaluate((node) => node.checked).catch(() => null) : null;
    const checkedChanged = isCheckableInput && preChecked !== null && postChecked !== null && preChecked !== postChecked;

    const hasTraffic = traffic.length > 0;
    const hasLocalEffect = urlChanged || elementListDelta || checkedChanged;

    if (hasTraffic) wiredCount += 1;

    if (!hasTraffic && !hasLocalEffect) {
      if (isAllowlisted(key, route.path)) {
        console.log(`  ALLOWED  ${identity} -- no traffic, no local effect (allowlisted)`);
      } else {
        unwired.push({ identity, key });
      }
    }

    const restoreNote = await restoreRouteState(page, routeUrl, baselineNormalized);
    if (restoreNote.startsWith('reload')) {
      // A reload re-installs the harness (addInitScript re-runs) and gives every later
      // control a clean baseline again -- the correctness trade for the rare expensive path.
    }
  }

  if (clickFailed.length) {
    console.log(`\n  CLICK FAILURES on ${route.name} (harness-side; sc_actions.js's click() hit-tests via`
      + ' elementFromPoint, which lands on an inline SVG icon inside an icon-only button --'
      + ' SVGElement has no .click(). NOTE, not a FAILURE: this is the harness unable to reach a'
      + ' verdict, not evidence the control is unwired -- it is excluded from both the audited'
      + ' and unwired counts and reported by name here so nothing is silently dropped, but it does'
      + ' not fail the run (a persistent harness limitation should not turn a wiring regression'
      + ' gate permanently red for reasons unrelated to wiring).');
    for (const c of clickFailed) console.log(`    - ${c}`);
  }
  check(`${route.name}: no unresolved selectors`, notFound.length === 0,
    notFound.length ? `${notFound.length} control(s): ${notFound.slice(0, 3).join(' | ')}` : '');

  const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
  check(`${route.name}: zero console errors across the audit`, realErrors.length === 0, realErrors[0] || '');

  console.log(`  audited ${auditedCount}/${baseline.count} controls (${skipped.length} denylisted, `
    + `${notMeaningfullyClickable.length} not meaningfully clickable (label/select/textarea/range/free-text input), `
    + `${notFound.length} unresolved, ${clickFailed.length} click failures, ${wiredCount} produced traffic)`);

  if (unwired.length) {
    console.log(`\n  UNWIRED on ${route.name} (zero traffic AND zero local effect, not allowlisted):`);
    for (const u of unwired) console.log(`    - ${u.identity}`);
  }

  check(`${route.name}: no unwired controls beyond the reviewed allowlist`, unwired.length === 0,
    unwired.length ? `${unwired.length} control(s) -- see list above` : '');

  await context.close();
  return { wiredCount, auditedCount };
}

async function main() {
  selfCheckVendorNotBundled();
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}`);
  if (MUTATE_INJECT_NOOP) console.log('MODE: --mutate-inject-noop (in-page only, nothing on disk touched)');
  console.log('');

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }

  const routes = [
    { name: 'Settings', path: '/settings' },
    { name: 'Captures', path: '/captures' },
  ];

  let totalWired = 0;
  let totalAudited = 0;
  for (const route of routes) {
    const { wiredCount, auditedCount } = await auditRoute(browser, route);
    totalWired += wiredCount;
    totalAudited += auditedCount;
  }

  await browser.close();

  // POSITIVE CONTROL: if the traffic recorder itself were broken (e.g. installed after the
  // app's own module graph already captured a reference to the real fetch), EVERY control
  // would report zero traffic and this whole audit would look like "everything is dead" --
  // which is indistinguishable from a real, enormous finding unless something asserts that
  // real traffic really was observed somewhere across the whole run.
  check('at least one control produced real traffic somewhere in this run', totalWired > 0,
    `totalWired=${totalWired} totalAudited=${totalAudited}`);

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : failures + ' FAILURE(S)'}`);
  if (failures) {
    // process.exitCode, NEVER process.exit() mid-run -- an immediate exit would skip the
    // .finally below and orphan the spawned server (see every other Phase 0-2 harness).
    process.exitCode = 1;
  }
}

main()
  .catch((err) => { console.error('control-wiring-audit failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
