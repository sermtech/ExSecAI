/**
 * LIVE check of the Phase 0b conflict notice against the RUNNING dashboard.
 *
 * The defect: a draft was re-seeded from the server whenever the server's copy
 * changed -- in an effect keyed on the query object for the agent and skill
 * modals, and on a five-second poll for the five Workflows editors. Unsaved
 * edits vanished with no message.
 *
 * The agent modal is the surface driven here because it is the one that can be
 * exercised without a running workflow. It touches the REAL data root, so per
 * the 2026-07-27 data-loss record it creates ONE uniquely-named agent, never
 * opens one it did not create, and deletes it in a finally block.
 *
 * Usage:  node test/manual/external-draft-live-check.mjs [--headed]
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEADED = process.argv.includes('--headed');
const ORIGIN = (process.argv.find(a => a.startsWith('--origin=')) || '').split('=')[1]
  || 'http://127.0.0.1:3001';

// The route validates against /^[a-z0-9-]+$/, so no underscore and no caps.
const NAME = `zz-draft-live-check-${Date.now().toString(36)}`;
const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const api = (p, init) => fetch(`${ORIGIN}${p}`, init);
const json = (p, init) => api(p, init).then(r => r.json());

let browser = null;
let made = false;
try {
  check('dashboard is answering', (await api('/api/status')).ok, ORIGIN);

  const mk = await json('/api/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: NAME, role: 'A throwaway agent for a live check. Safe to delete.' }),
  });
  made = !!(mk && !mk.error);
  check('throwaway agent created', made, NAME);
  if (!made) throw new Error('cannot proceed: ' + JSON.stringify(mk).slice(0, 200));

  browser = await chromium.launch({ channel: 'chrome', headless: !HEADED });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));

  await page.goto(`${ORIGIN}/agents`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  // Open the editor for our agent, whatever the card's affordance is called.
  const card = page.locator(`text=${NAME}`).first();
  await card.waitFor({ timeout: 20000 });
  await card.click();
  await page.waitForTimeout(1200);
  let editorOpen = await page.getByRole('button', { name: /^Edit$/ }).first()
    .waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  if (!editorOpen) {
    const editEntry = page.getByRole('button', { name: /edit/i }).first();
    if (await editEntry.count()) { await editEntry.click(); await page.waitForTimeout(1200); }
    editorOpen = await page.getByRole('button', { name: /^Edit$/ }).first()
      .waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  }
  check('agent editor modal opened', editorOpen);
  if (!editorOpen) throw new Error('never reached the agent editor');

  await page.getByRole('button', { name: /^Edit$/ }).first().click();
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors?.().length, null, { timeout: 30000 });

  const MINE = 'MY-UNSAVED-SENTENCE';
  await page.evaluate((mine) => {
    const ed = window.monaco.editor.getEditors()[0];
    ed.focus();
    ed.setPosition({ lineNumber: 1, column: 1 });
    ed.trigger('test', 'type', { text: mine + '\n' });
  }, MINE);
  await page.waitForTimeout(600);
  check('unsaved edit is in the editor',
    (await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue())).includes(MINE));

  // Something else rewrites the agent while the modal is open and dirty.
  const THEIRS = 'WRITTEN-BY-SOMETHING-ELSE';
  await json(`/api/agents/${encodeURIComponent(NAME)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: `# ${NAME}\n\n${THEIRS}\n` }),
  });

  // WITHOUT THIS the rest of the check is vacuous: "the draft survived" is
  // equally true when the client never fetched the new text at all, so the
  // refetch has to be OBSERVED, not assumed. Counted from the browser's own
  // requests rather than inferred from a timer.
  let refetches = 0;
  const wanted = `/api/agents/${encodeURIComponent(NAME)}`;
  page.on('request', r => { if (r.method() === 'GET' && r.url().includes(wanted)) refetches++; });

  // React Query v5 listens for `visibilitychange` ON WINDOW. Dispatching it at
  // `document` the ordinary way does NOT reach that listener, because the
  // event does not bubble unless asked to -- which is why the first version of
  // this check saw zero refetches and reported a vacuous pass.
  for (let i = 0; i < 3 && refetches === 0; i++) {
    await page.evaluate(() => {
      window.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await page.waitForTimeout(1500);
  }
  check('the client actually refetched the agent (instrument valid)', refetches > 0,
    `${refetches} GET(s)`);
  await page.waitForTimeout(1500);

  const afterRemote = await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue());
  check('THE DEFECT: unsaved edit survives the remote change',
    afterRemote.includes(MINE), afterRemote.slice(0, 60).replace(/\n/g, ' '));
  check('the remote text did not silently replace the draft',
    !afterRemote.includes(THEIRS));

  const notice = page.getByText(/changed on disk while you were editing/i);
  const noticeUp = await notice.waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  check('the conflict is reported rather than resolved', noticeUp);

  if (noticeUp) {
    await page.getByRole('button', { name: /discard mine, load theirs/i }).click();
    await page.waitForTimeout(800);
    const afterAccept = await page.evaluate(() => window.monaco.editor.getEditors()[0].getValue());
    check('"load theirs" takes the remote text', afterAccept.includes(THEIRS),
      afterAccept.slice(0, 60).replace(/\n/g, ' '));
    check('"load theirs" drops the local edit', !afterAccept.includes(MINE));
    check('the notice clears once resolved',
      await notice.count().then(n => n === 0).catch(() => false));
  }

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(CODE_ROOT, 'test/manual/_external-draft-live.png') });
} catch (err) {
  check('check completed', false, String(err).slice(0, 300));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (made) {
    const del = await api(`/api/agents/${encodeURIComponent(NAME)}`, { method: 'DELETE' })
      .then(r => r.ok).catch(() => false);
    console.log(`\n  cleanup: ${del ? 'removed' : 'FAILED TO REMOVE'} agent ${NAME}`);
    if (!del) { console.log('  DELETE THIS AGENT BY HAND.'); failed++; }
  }
}

console.log(`\n${results.filter(r => r.ok).length}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
