/**
 * REAL-BROWSER smoke for the voice-terminal UI
 * (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 5 controls).
 *
 * Drives real Chrome (channel 'chrome' -- bundled chromium is firewall
 * blocked on this box) against a RUNNING dashboard and asserts against the
 * SERVER where possible: the target checks read GET /api/terminal/sessions,
 * never only the DOM's opinion. It creates ONE terminal on the /ide page (which
 * opens the last-used or first workspace -- on a fresh root, create one first),
 * exercises the mic-target and Ctrl+C controls, and kills it; nothing that
 * writes config is clicked -- the Settings check asserts the "Add terminal
 * rows" button EXISTS and is enabled, because clicking it writes five real
 * rows to the live roster and that is the owner's click to make.
 *
 * Usage: node test/manual/voice-terminal-browser-smoke.mjs [--port 3001] [--headed]
 */
import { chromium } from 'playwright';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 3001;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HEADED = process.argv.includes('--headed');

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

async function serverSessions() {
  const res = await fetch(`${ORIGIN}/api/terminal/sessions`);
  return res.json();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(300);
  }
}

const beforeIds = new Set((await serverSessions()).sessions.map((s) => s.id));

const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let createdId = null;
try {
  // ---- /ide: create a terminal, drive the header controls ------------------
  await page.goto(`${ORIGIN}/ide`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New terminal' }).first().click({ timeout: 15000 });

  // Every terminal that appeared since we looked is ours to clean up, and the
  // mic button targets the focused group's ACTIVE one.
  const newIds = await waitFor(async () => {
    const { sessions } = await serverSessions();
    const mine = sessions.filter((s) => !beforeIds.has(s.id)).map((s) => s.id);
    return mine.length > 0 ? mine : null;
  });
  check('New terminal bound a PTY server-side', !!newIds, (newIds || []).join(', '));

  // Mic: make the active terminal the voice target. SERVER is the assertion.
  await page.getByRole('button', { name: /^Set voice target/ }).first().click({ timeout: 10000 });
  createdId = await waitFor(async () => {
    const { voiceTargetSessionId } = await serverSessions();
    return voiceTargetSessionId && newIds.includes(voiceTargetSessionId) ? voiceTargetSessionId : null;
  });
  check('mic button set the SERVER voice target to the active terminal', !!createdId, createdId ?? '');

  // The tab badge follows the broadcast, and the button reads pressed.
  // `exact`: a bare 'Voice target' substring also matches the "Set voice
  // target" button, which would pass before the broadcast ever arrived.
  const badge = await waitFor(() =>
    page.getByLabel('Voice target', { exact: true }).first().isVisible().catch(() => false));
  check('the tab shows the mic badge', !!badge);
  check('the mic control reads pressed', !!(await waitFor(() =>
    page.getByRole('button', { name: /^Release voice target/ }).first().isVisible().catch(() => false), 10000)));

  // Ctrl+C from the group header: harmless at an idle prompt, must not error.
  await page.getByRole('button', { name: /^Send Ctrl\+C to/ }).first().click();
  await sleep(500);
  check('Ctrl+C button clicked with no page error', errors.length === 0, errors[0] ?? '');

  // Release: server target back to null.
  await page.getByRole('button', { name: /^Release voice target/ }).first().click();
  const released = await waitFor(async () =>
    (await serverSessions()).voiceTargetSessionId === null);
  check('release cleared the SERVER voice target', !!released);

  // ---- Settings: the roster controls exist (asserted, never clicked) -------
  // The panel mounts only once opened (VoiceSettingsCard), so open it first.
  await page.goto(`${ORIGIN}/settings`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice settings' }).click({ timeout: 15000 });
  const addTerminalRows = page.getByRole('button', { name: /add terminal rows/i });
  const rosterButton = await waitFor(async () => {
    if (await addTerminalRows.isVisible().catch(() => false)) return true;
    // The roster lives deep in a scrollable panel; walk it into view.
    await addTerminalRows.scrollIntoViewIfNeeded().catch(() => {});
    return addTerminalRows.isVisible().catch(() => false);
  }, 20000);
  check('Voice settings shows the "Add terminal rows" control', !!rosterButton);
  if (rosterButton) {
    check('"Add terminal rows" is enabled (five rows pending)',
      await addTerminalRows.isEnabled());
  }

  check('zero page errors across the run', errors.length === 0, errors.join(' | '));
} finally {
  // Kill EVERY PTY this page created, not only the targeted one.
  const { sessions } = await serverSessions();
  const mine = sessions.filter((s) => !beforeIds.has(s.id));
  for (const s of mine) {
    await fetch(`${ORIGIN}/api/terminal/sessions/${s.id}`, { method: 'DELETE' });
  }
  const gone = await waitFor(async () =>
    !(await serverSessions()).sessions.some((s) => !beforeIds.has(s.id)));
  check('smoke terminals destroyed server-side', !!gone);
  await browser.close();
}

console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
