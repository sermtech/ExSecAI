/**
 * INTEGRATION SMOKE for the wake agent's own end-of-turn mode (`wake.endpoint`).
 *
 * Drives a REAL Chromium against a REAL running dashboard, because every gate
 * behind this change so far has been a vitest jsdom render: the panel's two
 * endword sub-controls, the PUT that writes the field, and the round trip back
 * through the `voice` cache have never been exercised through an actual browser
 * against an actual server.
 *
 * WRITES. Point it at a THROWAWAY data root on a spare port, never at the live
 * one -- it toggles voice settings, which persist to `<DATA_ROOT>/CONFIG/voice.json`.
 * The read-only companion pass is `--read-only`, which asserts and screenshots
 * without clicking anything that saves.
 *
 *   node test/manual/wake-endpoint-e2e.mjs --base http://127.0.0.1:3099
 *   node test/manual/wake-endpoint-e2e.mjs --base http://127.0.0.1:3001 --read-only
 *
 * Not under `test/*.test.js` on purpose: it needs a booted server and a browser,
 * which `npm test` neither provides nor should.
 */
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const BASE = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:3099';
const READ_ONLY = args.includes('--read-only');
const HEADED = args.includes('--headed');

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(`${name}${detail ? ` -- ${detail}` : ''}`);
    console.log(`  FAIL ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const api = async (path, init) => {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
};

/**
 * The panel renders BOTH pickers with the same three option labels, so every
 * query has to name its group -- that ambiguity is what `groupLabel` exists
 * for, and asserting through it proves the label actually reached the DOM.
 *
 * `exact: true` is load-bearing here and is a difference between the two test
 * libraries, not a nicety: "Hands-free end of turn" CONTAINS "End of turn", and
 * Playwright matches an accessible name by SUBSTRING by default while
 * testing-library matches a string exactly. The jsdom suite is right as written;
 * without this the same query resolves to both groups and throws on strict mode.
 */
const group = (page, name) => page.getByRole('group', { name, exact: true });

/** Which option a picker currently shows as chosen. The selected button carries
 *  the accent background; there is no aria-pressed on this control. */
async function selectedOption(page, groupName) {
  const buttons = group(page, groupName).getByRole('button');
  const n = await buttons.count();
  for (let i = 0; i < n; i++) {
    const cls = await buttons.nth(i).getAttribute('class');
    if (cls && cls.includes('--accent-primary')) return (await buttons.nth(i).textContent()).trim();
  }
  return null;
}

async function openVoicePanel(page) {
  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice settings' }).click({ timeout: 30_000 });
  await group(page, 'End of turn').waitFor({ timeout: 30_000 });
}

const browser = await chromium.launch({ headless: !HEADED });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log(`  [pageerror] ${e.message}`));

try {
  const before = await api('/api/voice');
  console.log(`\n=== ${READ_ONLY ? 'READ-ONLY' : 'WRITE'} pass against ${BASE} ===`);
  console.log(`    stored: endpoint.mode=${before.endpoint.mode} wake.endpoint=${before.wake.endpoint}\n`);

  console.log('-- the field exists and is served --');
  check('GET /api/voice carries wake.endpoint', typeof before.wake.endpoint === 'string',
    `got ${JSON.stringify(before.wake.endpoint)}`);
  check('it is a mode the reducer can run',
    ['vad', 'smartturn', 'endword'].includes(before.wake.endpoint), before.wake.endpoint);

  await openVoicePanel(page);

  console.log('-- both pickers render, and are separately addressable --');
  check('the composer picker is present', await group(page, 'End of turn').count() === 1);
  check('the hands-free picker is present', await group(page, 'Hands-free end of turn').count() === 1);

  const composerShown = await selectedOption(page, 'End of turn');
  const wakeShown = await selectedOption(page, 'Hands-free end of turn');
  console.log(`     composer picker shows: ${composerShown}`);
  console.log(`     hands-free picker shows: ${wakeShown}`);
  const LABEL = { vad: 'Silence timer', smartturn: 'Smart Turn', endword: 'End phrase' };
  check('the composer picker shows the stored endpoint.mode', composerShown === LABEL[before.endpoint.mode]);
  check('the hands-free picker shows the stored wake.endpoint', wakeShown === LABEL[before.wake.endpoint]);

  if (READ_ONLY) {
    await page.screenshot({ path: 'test/manual/_wake-endpoint-live.png', fullPage: false });
    console.log('     screenshot -> test/manual/_wake-endpoint-live.png');
  } else {
    // ---------------------------------------------------------------------
    // THE DEFECT THE REVIEW PASS FOUND, in a real browser: the phrase editor
    // was gated on the COMPOSER's mode, so choosing End phrase for the
    // hands-free agent alone left it unreachable.
    // ---------------------------------------------------------------------
    console.log('-- the hands-free picker writes the WAKE section --');
    await group(page, 'Hands-free end of turn').getByRole('button', { name: 'End phrase' }).click();
    await page.waitForTimeout(1200);
    const afterWake = await api('/api/voice');
    check('wake.endpoint is now endword', afterWake.wake.endpoint === 'endword', afterWake.wake.endpoint);
    check('endpoint.mode was NOT touched', afterWake.endpoint.mode === before.endpoint.mode,
      `${before.endpoint.mode} -> ${afterWake.endpoint.mode}`);
    check('the wake LEASE survived the patch', afterWake.wake.listener === before.wake.listener);

    console.log('-- and the phrase editor follows it (the review finding) --');
    const phraseBox = page.getByLabel('Add an end phrase');
    await phraseBox.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
    check('the end-phrase editor is REACHABLE with only the wake agent on endword',
      await phraseBox.count() === 1 && await phraseBox.isVisible());
    check('the long-form ceiling stays HIDDEN (it does nothing in wake mode)',
      await page.getByLabel('Long-form ceiling').count() === 0);

    console.log('-- the composer picker still owns the ceiling --');
    await group(page, 'End of turn').getByRole('button', { name: 'End phrase' }).click();
    await page.waitForTimeout(1200);
    const afterBoth = await api('/api/voice');
    check('endpoint.mode is now endword', afterBoth.endpoint.mode === 'endword', afterBoth.endpoint.mode);
    check('the long-form ceiling appears for the composer',
      await page.getByLabel('Long-form ceiling').count() > 0);

    console.log('-- restoring, and the gate closes again --');
    await group(page, 'End of turn').getByRole('button', { name: 'Silence timer' }).click();
    await page.waitForTimeout(1200);
    check('the ceiling is hidden again', await page.getByLabel('Long-form ceiling').count() === 0);
    check('but the phrase editor stays, because the wake agent still needs it',
      await page.getByLabel('Add an end phrase').count() === 1);

    await group(page, 'Hands-free end of turn').getByRole('button', { name: 'Silence timer' }).click();
    await page.waitForTimeout(1200);
    const restored = await api('/api/voice');
    check('back to the shipped default', restored.wake.endpoint === 'vad', restored.wake.endpoint);
    check('and now neither endword control is rendered',
      await page.getByLabel('Add an end phrase').count() === 0);

    console.log('-- the server refuses a mode the reducer cannot run --');
    const bad = await fetch(`${BASE}/api/voice`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wake: { endpoint: 'whenever' } }),
    });
    check('PUT wake.endpoint=whenever is rejected', bad.status >= 400, `status ${bad.status}`);
  }
} finally {
  await browser.close();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAILED: ${f}`);
process.exit(failures.length ? 1 : 0);
