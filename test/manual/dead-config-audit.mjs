/**
 * Phase 3 of docs/plans/2026-07-31-page-agent-adoption.md (section 6): the dead-config diff.
 * Where `control-wiring-audit.mjs` asks "does clicking this control do ANYTHING", this asks a
 * narrower, sharper question about a specific page: "does the served config say one thing while
 * the control shows another" (check a), and "does every key the server actually serves have a
 * control somewhere on this page, or an explicit, reviewed reason why not" (check b).
 *
 * Check (b) is the one that matters more (the plan says so, and this repo's own history proves
 * it): `endpoint.threshold` was validated, stored, served, and compared against a hard-coded
 * constant no socket setup ever overrode for weeks (fixed 2026-07-29, commit 10ee287f) --
 * check (a) alone would never have caught that, because nothing was rendering the WRONG value;
 * nothing was reading the value AT ALL. Check (a) catches a control that lies about what is
 * saved; check (b) catches a key that was never given a control (or a reviewed reason why not)
 * in the first place.
 *
 * SCOPE: one fixture so far, `fixtures/config-control-map/voice.json` -- the page named by the
 * defects that actually happened (endpoint.mode, endpoint.threshold, capture.echoCancellation,
 * per that fixture's own header comment). The map is hand-written and does not scale to every
 * endpoint automatically; growing it to another page means adding another fixture file here,
 * not extending this script.
 *
 * WHY NATIVE PLAYWRIGHT CLICKS, NOT THE VENDORED sc_actions.js: this script's job is to OPEN a
 * panel/disclosure and READ rendered state, not to prove a click is wired (that is
 * `control-wiring-audit.mjs`'s job, and it is the one that vendors and injects sc_actions.js).
 * A native Playwright `.click()` is a real, trusted click and is simpler and no less valid for
 * driving our own UI open. The mutation demos below manipulate in-memory JavaScript objects
 * (never the DOM, never the real server) for the same reason: they are proving the COMPARISON
 * logic fires correctly, not exercising a click path.
 *
 * Two checks, run for every fixture:
 *   (a) for each mapped `keyPath`, resolve its `control` on the page and compare the rendered
 *       value to the value at that keyPath in the served JSON.
 *   (b) flatten the served JSON to leaf dot-paths; every leaf must appear either in a `mappings`
 *       entry or in the fixture's `serverOnly` allowlist (each with a stated reason). Anything
 *       left over is a NEW key the map has not been told about -- exactly the "validated,
 *       stored, served, and read by nothing" shape, except here it announces itself instead of
 *       waiting to be found by owner pain.
 *
 * MUTATION DEMOS (must be watched to fail, not just asserted -- nothing on disk or on the real
 * server is ever touched by either):
 *   --mutate-fake-key=<name>   adds `served[<name>] = 'MUTATION_TEST_VALUE'` to the IN-MEMORY
 *                              copy of the fetched config, after the real fetch, before check
 *                              (b) runs. Proves check (b) fails and names the key.
 *   --mutate-flip=<keyPath>    forces the value check (a) compares the RENDERED control against
 *                              to be a deliberately wrong one (bool flipped, number offset,
 *                              string suffixed) instead of the real served value at that
 *                              keyPath. Proves check (a) fails and names keyPath + the control.
 *
 * Usage:
 *   node test/manual/dead-config-audit.mjs
 *   node test/manual/dead-config-audit.mjs --mutate-fake-key=totallyMadeUpKey
 *   node test/manual/dead-config-audit.mjs --mutate-flip=endpoint.mode
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAP_DIR = path.join(CODE_ROOT, 'test', 'manual', 'fixtures', 'config-control-map');
const PORT = Number(process.env.SMOKE_PORT || 3996);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const mutateFakeKeyArg = process.argv.find((a) => a.startsWith('--mutate-fake-key='));
const MUTATE_FAKE_KEY = mutateFakeKeyArg ? mutateFakeKeyArg.slice('--mutate-fake-key='.length) : null;
const mutateFlipArg = process.argv.find((a) => a.startsWith('--mutate-flip='));
const MUTATE_FLIP = mutateFlipArg ? mutateFlipArg.slice('--mutate-flip='.length) : null;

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

// --- seed a THROWAWAY data root, exactly as every other Phase 0-3 harness does ---
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-dead-config-data-'));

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

function getPath(obj, dotted) {
  return dotted.split('.').reduce((acc, k) => (acc === undefined || acc === null ? undefined : acc[k]), obj);
}

/** Recursively flatten a plain-object config down to LEAF dot-paths. Arrays and primitives
 *  are leaves; a plain object is a namespace and is recursed into. */
function flattenLeafPaths(obj, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out.push(...flattenLeafPaths(v, dotted));
    } else {
      out.push(dotted);
    }
  }
  return out;
}

function numbersClose(a, b) {
  return Math.abs(Number(a) - Number(b)) < 1e-6;
}

function valuesEqual(rendered, served) {
  if (typeof rendered === 'number' || typeof served === 'number') return numbersClose(rendered, served);
  if (typeof rendered === 'boolean' || typeof served === 'boolean') return Boolean(rendered) === Boolean(served);
  return rendered === served;
}

/** A value guaranteed to differ from `value`, for the --mutate-flip demo. Type-aware so the
 *  comparison in readControl still makes sense (e.g. a number vs a number, not a number vs a
 *  string that every readAs would already read as unequal for the wrong reason). */
function otherValue(value) {
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value + 1;
  return `${value}__MUTATED__`;
}

async function runOpenSequence(page, steps) {
  for (const step of steps) {
    if (step.action === 'clickButtonByText') {
      await page.getByRole('button', { name: step.text, exact: true }).first().click();
      await page.waitForTimeout(400);
    } else if (step.action === 'clickDisclosureByLabel') {
      await page.getByRole('button', { name: step.text, exact: true }).first().click();
      await page.waitForTimeout(200);
    } else {
      throw new Error(`unknown openSequence action: ${step.action}`);
    }
  }
}

/** Resolve one control and read its CURRENT rendered value. Throws (rather than returning a
 *  sentinel) when a resolver cannot make sense of the page -- a control that used to exist and
 *  no longer does is exactly the kind of thing this audit must not swallow silently. */
async function readControl(page, control) {
  switch (control.kind) {
    case 'checkboxByLabel': {
      const loc = page.locator('label').filter({ hasText: control.label }).first().locator('input[type="checkbox"]');
      const value = await loc.isChecked();
      return { value, describe: `checkbox labelled "${control.label}"` };
    }
    case 'selectByAriaLabel': {
      const loc = page.locator(`select[aria-label="${control.ariaLabel}"]`);
      const value = await loc.inputValue();
      return { value, describe: `select[aria-label="${control.ariaLabel}"]` };
    }
    case 'sliderByLabel': {
      const loc = page.locator(
        `xpath=//span[normalize-space(text())="${control.label}"]/following-sibling::input[@type="range"]`,
      ).first();
      const raw = await loc.inputValue();
      return { value: Number(raw), describe: `slider labelled "${control.label}"` };
    }
    case 'toggleGroup': {
      const marker = 'bg-[var(--accent-primary)]';
      let selectedValue;
      let matches = 0;
      for (const opt of control.options) {
        const btn = page.getByRole('button', { name: opt.buttonText, exact: true }).first();
        const cls = (await btn.getAttribute('class')) || '';
        if (cls.includes(marker)) { selectedValue = opt.value; matches += 1; }
      }
      if (matches !== 1) {
        throw new Error(
          `toggleGroup [${control.options.map((o) => o.buttonText).join('/')}] ambiguous read `
          + `(${matches} option(s) marked selected, expected exactly 1)`,
        );
      }
      return { value: selectedValue, describe: `toggleGroup [${control.options.map((o) => o.buttonText).join('/')}]` };
    }
    default:
      throw new Error(`unknown control kind: ${control.kind}`);
  }
}

async function runFixture(browser, fixturePath) {
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const name = path.basename(fixturePath, '.json');
  console.log(`\n=== ${name} (${fixture.apiGet}, route ${fixture.route}) ===`);

  const servedResp = await fetch(`${ORIGIN}${fixture.apiGet}`);
  check(`${name}: GET ${fixture.apiGet} succeeded`, servedResp.ok, `status=${servedResp.status}`);
  const served = await servedResp.json();

  if (MUTATE_FAKE_KEY) {
    served[MUTATE_FAKE_KEY] = 'MUTATION_TEST_VALUE';
    console.log(`  MODE: --mutate-fake-key=${MUTATE_FAKE_KEY} (added to the in-memory served copy only)`);
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

  await gotoAndSettle(page, `${ORIGIN}${fixture.route}`);

  const baselineDehydrate = await page.evaluate(() => window.__exsecaiDehydrate());
  check(`${name}: dehydrator returned a non-empty page before opening any control`,
    baselineDehydrate.count > 0 && baselineDehydrate.text.length > 0,
    `count=${baselineDehydrate.count} chars=${baselineDehydrate.text.length}`);

  await runOpenSequence(page, fixture.openSequence || []);

  // ---- check (a): rendered state must equal served value ----
  let mismatches = 0;
  let readErrors = 0;
  for (const mapping of fixture.mappings) {
    let servedValue = getPath(served, mapping.keyPath);
    if (MUTATE_FLIP === mapping.keyPath) {
      const original = servedValue;
      servedValue = otherValue(servedValue);
      console.log(`  MODE: --mutate-flip=${mapping.keyPath} (comparing rendered against ${JSON.stringify(servedValue)} instead of the real served ${JSON.stringify(original)})`);
    }
    let read;
    try {
      read = await readControl(page, mapping.control);
    } catch (err) {
      readErrors += 1;
      check(`${name}: ${mapping.keyPath} -- control resolves and reads`, false, err.message);
      continue;
    }
    const ok = valuesEqual(read.value, servedValue);
    if (!ok) mismatches += 1;
    check(`${name}: ${mapping.keyPath} rendered == served`, ok,
      ok ? '' : `keyPath="${mapping.keyPath}" control=${read.describe} rendered=${JSON.stringify(read.value)} served=${JSON.stringify(servedValue)}`);
  }
  check(`${name}: check (a) -- no rendered/served mismatches`, mismatches === 0 && readErrors === 0,
    `${mismatches} mismatch(es), ${readErrors} control(s) failed to resolve`);

  const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
  check(`${name}: zero console errors while opening and reading controls`, realErrors.length === 0, realErrors[0] || '');

  await context.close();

  // ---- check (b): every served leaf key is claimed by a mapping or an explicit serverOnly ----
  const leaves = flattenLeafPaths(served);
  const mappedKeys = new Set((fixture.mappings || []).map((m) => m.keyPath));
  const serverOnlyKeys = new Set((fixture.serverOnly || []).map((s) => s.keyPath));
  const unclaimed = leaves.filter((k) => !mappedKeys.has(k) && !serverOnlyKeys.has(k));
  check(`${name}: check (b) -- every served key is mapped or explicitly serverOnly`, unclaimed.length === 0,
    unclaimed.length ? `UNCLAIMED: ${unclaimed.join(', ')}` : `${leaves.length} leaf keys, all claimed`);

  // A serverOnly or mapping entry naming a key the server no longer serves is a stale fixture,
  // not a defect in the app -- reported as a notice, not a failure (mirrors the asymmetric
  // philosophy of ui-snapshot-gate.mjs and route-graph-audit.mjs for the identical reason).
  const leafSet = new Set(leaves);
  const staleServerOnly = [...serverOnlyKeys].filter((k) => !leafSet.has(k));
  const staleMapped = [...mappedKeys].filter((k) => !leafSet.has(k));
  if (staleServerOnly.length) console.log(`  NOTE  serverOnly entries naming keys no longer served (stale, not a failure): ${staleServerOnly.join(', ')}`);
  if (staleMapped.length) console.log(`  NOTE  mapping entries naming keys no longer served (stale, not a failure): ${staleMapped.join(', ')}`);
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}`);
  if (MUTATE_FAKE_KEY) console.log(`MODE: --mutate-fake-key=${MUTATE_FAKE_KEY}`);
  if (MUTATE_FLIP) console.log(`MODE: --mutate-flip=${MUTATE_FLIP}`);

  const fixtureFiles = fs.readdirSync(MAP_DIR).filter((f) => f.endsWith('.json')).map((f) => path.join(MAP_DIR, f));
  check('at least one config-control-map fixture found', fixtureFiles.length > 0, `dir=${MAP_DIR}`);

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }

  for (const f of fixtureFiles) {
    await runFixture(browser, f);
  }

  await browser.close();

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : failures + ' FAILURE(S)'}`);
  if (failures) {
    // process.exitCode, NEVER process.exit() mid-run -- see every other Phase 0-3 harness.
    process.exitCode = 1;
  }
}

main()
  .catch((err) => { console.error('dead-config-audit failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
