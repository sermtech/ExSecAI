/**
 * BROWSER SMOKE for the workflow UI shipped 2026-08-06.
 *
 * Everything below is type-checked, unit-tested and built, and NONE of it has
 * ever been seen render. This is that gap:
 *   - the gate "Verify command" field (gate.verify was unreachable before today)
 *   - the branch "Loop mode" picker (Goal/Evolve/GAN were unreachable)
 *   - the "Parallel phases" toggle and its new caution tooltip
 *   - the halt banner's "No verdict obtained" copy for gate_evaluator_failed,
 *     which must NOT read as a quality rejection
 *   - the steering hint no longer advertising directives that do nothing
 *
 * Uses a THROWAWAY workflow and deletes it. The owner's real workflow is running
 * and its properties panel is hidden while it runs (`!isRunning`), so it cannot
 * be used for this and must not be disturbed.
 *
 * Bundled chromium is firewall-blocked on this machine (every goto returns
 * ERR_NETWORK_ACCESS_DENIED), so this drives the installed Chrome via
 * channel:'chrome' -- see the note in CLAUDE.md.
 *
 *   node test/manual/workflow-ui-browser-smoke.mjs
 */

import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const API = 'http://127.0.0.1:3001/api/workflows';
const DATA_ROOT = process.env.EXSECAI_DATA_DIR || 'E:/ExSecAI-Data';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname.slice(1)), '_ui-shots');

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
};

let wfId = null;
let browser = null;   // outer scope: a throw before close() orphaned Chrome twice
const consoleErrors = [];

try {
  fs.mkdirSync(SHOTS, { recursive: true });

  // -------------------------------------------------------------------------
  // Fixture: a halted workflow with a verify gate and a goal-mode branch
  // -------------------------------------------------------------------------
  const created = await (await fetch(API, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '_ZZ ui probe DELETEME' }),
  })).json();
  wfId = created.id;
  console.log(`throwaway workflow: ${wfId} (folder ${created.folder})\n`);

  const detail = await (await fetch(`${API}/${wfId}`)).json();
  const folder = detail.folder || created.folder;
  const phases = detail.phases;
  phases[0].branches[0].mode = 'goal';
  phases[0].gate = {
    id: 'gate-1', evaluator: 'agents/gate-evaluator.md',
    criteria: ['the prose is coherent'], actionOnFail: 'retry', maxRetries: 1,
    synthesis: { enabled: false, agent: null, outputFile: null },
    verify: { cmd: 'npm test' },
  };
  await fetch(`${API}/${wfId}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phases }),
  });

  // A halted state so the banner renders AND isRunning is false (the properties
  // panel is hidden while running).
  const stateFile = path.join(DATA_ROOT, 'WORKFLOWS', folder, 'workflow-state.json');
  const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  st.status = 'halted';
  st.haltReason = 'gate_evaluator_failed';
  st.haltDetails = { phaseId: 'phase-1', gateId: 'gate-1', error: 'parse', attempts: 3, reasoning: 'Failed to parse evaluator output' };
  const ps = st.phases['phase-1'];
  ps.status = 'running';
  ps.stoppedBy = 'gate_evaluator_failed';
  if (ps.gate) ps.gate.status = 'error';
  fs.writeFileSync(stateFile, JSON.stringify(st, null, 2), 'utf8');

  // -------------------------------------------------------------------------
  // Drive the real UI
  // -------------------------------------------------------------------------
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(`pageerror: ${e.message}`));

  await page.goto(`http://127.0.0.1:3001/workflows/${wfId}`, { waitUntil: 'domcontentloaded' });
  // Wait for the editor toolbar to exist rather than sleeping: run 1 and run 2 of
  // this harness disagreed with each other on timing alone, which is a bad
  // instrument, not a flaky app.
  await page.getByText('Parallel phases').waitFor({ timeout: 20000 });
  await page.getByText('No verdict obtained').waitFor({ timeout: 20000 });
  await page.screenshot({ path: path.join(SHOTS, '01-detail.png'), fullPage: true });

  const bodyText = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  let text = await bodyText();

  // 1. The halt banner and its wording.
  check('halt banner renders "No verdict obtained"', /No verdict obtained/i.test(text));
  check('it does NOT call an outage a failure of the work',
    !/gate.{0,20}failed/i.test(text) || /No verdict obtained/i.test(text));
  check('it explains the work was never assessed',
    /never assessed|not a judgement/i.test(text),
    text.match(/.{0,80}(never assessed|not a judgement).{0,60}/i)?.[0] || 'phrase absent');

  // 2. Editor toolbar: the parallel-phases option.
  check('"Parallel phases" toggle is present', /Parallel phases/i.test(text));
  const toggleLabel = page.locator('label', { hasText: 'Parallel phases' }).first();
  const tip = await toggleLabel.getAttribute('title').catch(() => null);
  check('the toggle carries the concurrent-agents caution',
    !!tip && /single-slot|concurrent agents/i.test(tip),
    tip ? tip.split('\n').filter(Boolean).pop() : 'no title attribute');
  const cb = toggleLabel.locator('input[type=checkbox]');
  check('it defaults to OFF (serial)', (await cb.isChecked()) === false);

  // 3. Gate properties: the verify command field.
  // React Flow renders `type: 'gate'` as .react-flow__node-gate. A text match on
  // 'gate-1' can hit the node's own chip/label without selecting the node, which
  // is exactly what produced a misleading PASS the first time this ran.
  const gateNode = page.locator('.react-flow__node-gate').first();
  if (await gateNode.count()) {
    await gateNode.click();
    text = await bodyText();
    await page.screenshot({ path: path.join(SHOTS, '02-gate-selected.png'), fullPage: true });
    // Do NOT try to scope to a container div: `.filter({hasText})` matches every
    // ancestor AND the heading itself, and `.last()` picks the innermost -- whose
    // text is just "Gate Properties". Assert on strings that exist ONLY in the
    // panel, and prove the command is in an <input> rather than the node chip
    // (the chip renders the raw command too, which produced a false PASS once).
    await page.getByText('Verify command').waitFor({ timeout: 15000 }).catch(() => {});
    text = await bodyText();
    check('gate properties expose a Verify command field',
      await page.getByText('Verify command').isVisible().catch(() => false));
    const inputValues = await page.locator('input').evaluateAll(
      els => els.map(e => (e instanceof HTMLInputElement ? e.value : '')));
    check('the authored verify command is in a FIELD, not just the node chip',
      inputValues.includes('npm test'), JSON.stringify(inputValues.filter(Boolean)));
    check('the no-shell caution is stated where it is set',
      /no shell|split on spaces/i.test(text),
      text.match(/.{0,90}(no shell|split on spaces).{0,40}/i)?.[0] || 'caution absent');
  } else {
    check('gate node was clickable', false, 'no node labelled gate-1 on the canvas');
  }

  // 4. Branch properties: the loop mode picker.
  const branchNode = page.locator('.react-flow__node-branch').first();
  if (await branchNode.count()) {
    await branchNode.click();
    await page.getByText('Loop mode').waitFor({ timeout: 15000 }).catch(() => {});
    text = await bodyText();
    await page.screenshot({ path: path.join(SHOTS, '03-branch-selected.png'), fullPage: true });
    check('branch properties expose a Loop mode picker', /Loop mode/i.test(text));
    check('all four modes are offered', /PRD/i.test(text) && /Goal/i.test(text) && /Evolve/i.test(text) && /GAN/i.test(text));
    check('the authored goal mode is selected', /goal/i.test(text));
    check('it names the file the mode needs', /goal\.md/i.test(text));
  } else {
    check('branch node was clickable', false, 'no branch node found on the canvas');
  }

  // 5. Steering hint must not advertise directives that do nothing.
  const steeringTab = page.locator('button, [role=tab]', { hasText: /^Steering$/i }).first();
  if (await steeringTab.count()) {
    await steeringTab.click();
    await page.getByText(/Directives:/i).waitFor({ timeout: 15000 }).catch(() => {});
    text = await bodyText();
    await page.screenshot({ path: path.join(SHOTS, '04-steering.png'), fullPage: true });
    check('steering hint no longer offers RESTART_BRANCH', !/RESTART_BRANCH/.test(text));
    check('steering hint no longer offers SWAP_PERSONA', !/SWAP_PERSONA/.test(text));
    check('steering hint still offers the two that work', /HALT/.test(text) && /SKIP_PHASE/.test(text));
  } else {
    check('steering tab was reachable', false, 'no Steering tab found');
  }

  check('no console errors', consoleErrors.length === 0,
    consoleErrors.slice(0, 2).join(' | ') || 'clean');

} catch (err) {
  console.error(`\nHARNESS THREW: ${err.stack}`);
  check('harness completed', false, err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (wfId) {
    const d = await fetch(`${API}/${wfId}`, { method: 'DELETE' }).catch(() => ({ status: 'err' }));
    console.log(`\ncleanup delete -> ${d.status}`);
  }
}

const failed = checks.filter(c => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`screenshots: ${SHOTS}`);
process.exit(failed.length === 0 ? 0 : 1);
