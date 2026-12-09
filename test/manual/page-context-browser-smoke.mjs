/**
 * Phase 4 of docs/plans/2026-07-31-page-agent-adoption.md: prove the "Attach current
 * view" chip stages a truthful block in the composer and sends nothing, and MEASURE
 * what the real block costs on the real routes.
 *
 * The measurement is not decoration. Phase 0 measured the RAW dehydrate text, which
 * carries a CSS selector per element; the chat block drops those (a selector is a click
 * target, and section 9 of the plan rejects LLM-driven operation of our own GUI). The
 * only honest way to size the artifact we actually ship is to drive the one in-app copy
 * and read what lands in the textarea -- a second renderer here would be a second thing
 * to drift.
 *
 * Boots against a SEEDED THROWAWAY data root under the OS temp dir, never
 * D:\ExSecAI-Data -- its retention sweep is live at all times and destroyed 662 MB of
 * user files in July (CLAUDE.md, 2026-07-27).
 *
 * Usage: node test/manual/page-context-browser-smoke.mjs
 * Prereq: the client must be built (npx vite build) -- the server only serves client/dist.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.SMOKE_PORT || 3997);
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** The plan's on-demand ceiling (section 3): above this, a route needs a reducer. */
const TOKEN_CEILING = 8000;
/**
 * Form controls on /settings with no accessible name. A control nobody named is
 * invisible to this block AND to a screen reader, so this is an accessibility
 * number that happens to gate a chat feature. It was 43 of 59 before accessible
 * names were read and the session-profile selects were labelled. Lower it when it
 * drops; raising it needs a reason in the commit message.
 */
const UNNAMED_BASELINE = 14;

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  -- ' + detail : ''}`);
  if (!ok) failures += 1;
}

if (!fs.existsSync(path.join(CODE_ROOT, 'scripts', 'dashboard', 'client', 'dist', 'index.html'))) {
  console.error('client/dist is missing - run `npx vite build` in scripts/dashboard/client first');
  process.exit(2);
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-pagectx-data-'));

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

/** Never networkidle: the app holds one multiplexed SSE connection open permanently. */
async function gotoAndSettle(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('aside[aria-label="Main navigation"]').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
}

async function main() {
  await waitForServer();
  console.log(`server up on ${PORT}\ndata root ${dataRoot}\n`);

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    console.log(`  (retrying browser launch after: ${err.message.split('\n')[0]})`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // The panel remembers its own open state; opening it this way avoids depending on
  // the FAB's position, which the mobile work moves around.
  await context.addInitScript(() => localStorage.setItem('secretary-chat-panel-open', 'true'));

  const routes = ['/', '/tasks', '/settings', '/captures', '/files'];
  const rows = [];
  let deepChecksRan = false;

  for (const route of routes) {
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

    await gotoAndSettle(page, `${ORIGIN}${route}`);

    const chip = page.getByRole('button', { name: 'Attach current view' });
    check(`${route}: the chip is present in the composer`, await chip.count() === 1,
      `found ${await chip.count()}`);
    if (await chip.count() !== 1) { await page.close(); continue; }

    // What the page costs RAW, from the same in-app dehydrator, for comparison.
    const raw = await page.evaluate(() => window.__exsecaiDehydrate({ maxElements: 300 }));

    await chip.click();
    await page.waitForTimeout(1500);
    const block = await page.locator('textarea').first().inputValue();

    // POSITIVE CONTROL. Every check below passes vacuously on an empty textarea: a chip
    // that silently did nothing would leave a plausible row of zeros and a green run.
    check(`${route}: the chip staged a non-empty block`, block.length > 0, `${block.length} chars`);
    if (!block.length) { await page.close(); continue; }

    check(`${route}: block opens with the untrusted-content preamble`,
      block.startsWith('UNTRUSTED PAGE TEXT'), block.slice(0, 40));
    check(`${route}: block names this route`, block.includes(`route: ${route}`),
      (block.match(/^route: .*$/m) || ['(none)'])[0]);
    check(`${route}: block carries no CSS selector`, !block.includes('sel=') && !block.includes('nth-of-type'));

    // The chat panel excludes itself: the user means the screen BEHIND the composer,
    // and the chip reasoning about its own button is noise at best.
    check(`${route}: the composer's own controls are excluded`,
      !block.includes('Attach current view') && !block.includes('Message the agent'));

    const header = block.match(/^controls: (\d+) of (\d+) described(.*)$/m);
    const listed = (block.match(/^\[\d+\] </gm) || []).length;
    const skipped = Number((header?.[3].match(/\((\d+) unnamed/) || [])[1] || 0);
    const omitted = Number((header?.[3].match(/-- (\d+) not shown/) || [])[1] || 0);
    check(`${route}: the stated control count matches the lines present`,
      !!header && Number(header[1]) === listed,
      header ? `header says ${header[1]}, ${listed} lines` : 'no controls header');
    // described + skipped + omitted must account for every control on the page: a
    // control can be described, be silent, or not fit, and nothing may fall between.
    check(`${route}: every control is accounted for in the header`,
      !!header && listed + skipped + omitted === Number(header[2]),
      header ? `${listed}+${skipped}+${omitted} vs ${header?.[2]}` : '');
    check(`${route}: PARTIAL is claimed when and only when controls did not fit`,
      !!header && (omitted > 0) === header[3].includes('PARTIAL'),
      header ? header[0] : '');

    // The state that the experiment showed is the whole value of this block.
    if (route === '/settings') {
      check('/settings: the block reports what controls are SET TO',
        /\bchecked\b/.test(block) && /value="/.test(block) && /selected="/.test(block),
        'expected checked / value= / selected= in the block');
      check('/settings: no secret field value is printed', !/value="(?!\(hidden\))[^"]*(?:sk-|xox|bot\d)/.test(block));

      // The seven "Default Profile per Session Type" selects were the whole reason
      // accessible names went in: identical, adjacent, and previously anonymous.
      const profiles = [...block.matchAll(/label="Default context profile for ([^"]+)"/g)].map((m) => m[1]);
      check('/settings: every session-profile select is named by its session type',
        profiles.length === 7, `found ${profiles.length}: ${profiles.join(', ')}`);

      // A control with no accessible name is invisible to this block AND to a screen
      // reader. Reported as a number with a ceiling so it cannot quietly grow back.
      const unnamed = await page.evaluate(async () => {
        const ex = Array.from(document.querySelectorAll('[data-page-context-exclude]'));
        for (const el of ex) el.setAttribute('data-page-agent-ignore', 'true');
        try {
          const r = await window.__exsecaiDehydrate({ maxElements: 300, accessibleNames: true, includeState: true });
          const forms = r.elements.filter((e) => ['input', 'select', 'textarea'].includes(e.tag));
          return { total: forms.length, anonymous: forms.filter((e) => !e.label && !e.text).length };
        } finally { for (const el of ex) el.removeAttribute('data-page-agent-ignore'); }
      });
      console.log(`  info /settings form controls: ${unnamed.total}, of which unnamed: ${unnamed.anonymous}`);
      check('/settings: unnamed form controls stay at or below the reviewed baseline',
        unnamed.anonymous <= UNNAMED_BASELINE,
        `${unnamed.anonymous} unnamed of ${unnamed.total} (baseline ${UNNAMED_BASELINE})`);
    }

    // Nothing was sent. The block sits in the composer until a human presses send.
    const assistantTurns = await page.locator('[data-role="assistant"]').count().catch(() => 0);
    check(`${route}: nothing was sent -- the block is staged, not transmitted`,
      assistantTurns === 0 && block.length > 0);

    if (route === '/tasks') {
      // One route gets the deeper identity check: every index in the block must exist
      // in a raw dehydrate of the same page. (The reverse does not hold -- the raw run
      // includes the chat panel, which the block excludes by design.)
      const blockIdx = new Set([...block.matchAll(/^\[(\d+)\] </gm)].map((m) => Number(m[1])));
      const rawIdx = new Set(raw.elements.map((e) => e.index));
      const stray = [...blockIdx].filter((i) => !rawIdx.has(i));
      check('/tasks: every element in the block exists on the live page', stray.length === 0,
        stray.length ? `stray indices: ${stray.slice(0, 5).join(',')}` : `${blockIdx.size} indices checked`);
      check('/tasks: the block really is a subset (the panel was excluded)',
        blockIdx.size < rawIdx.size, `block ${blockIdx.size} vs raw ${rawIdx.size}`);
      deepChecksRan = true;
    }

    const realErrors = consoleErrors.filter((t) => !/favicon|404/i.test(t));
    check(`${route}: zero console errors`, realErrors.length === 0, realErrors[0] || '');

    rows.push({
      route,
      controls: header ? Number(header[2]) : listed,
      blockChars: block.length,
      blockTokens: Math.round(block.length / 4),
      rawChars: raw.text.length,
      rawTokens: Math.round(raw.text.length / 4),
    });
    await page.close();
  }

  // --- the revealed-secret case, end to end -----------------------------------
  // The Bot Token field is `type={showToken ? 'text' : 'password'}`. Hidden, the
  // password check covers it; REVEALED it is a plain text input with no name, no
  // aria-label and a specimen token for a placeholder, and the block would have
  // carried the real token into a chat message. This types a fake token, reveals it,
  // and asserts on what the chip actually stages.
  {
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
    await gotoAndSettle(page, `${ORIGIN}/settings`);
    await page.getByRole('button', { name: 'Channels' }).click();
    await page.waitForTimeout(1000);

    // With the token empty, the Test button is `disabled={isTesting || !form.bot_token}`
    // -- a REAL greyed-out control. The vendored walker calls a disabled element
    // non-interactive (dom_tree.js:840), so before `includeDisabled` this button could
    // not appear in the block at all, and "why can I not click Test" was unanswerable.
    await page.getByRole('button', { name: 'Attach current view' }).click();
    await page.waitForTimeout(1200);
    const preBlock = await page.locator('textarea').first().inputValue();
    const testLine = (preBlock.match(/^\[\d+\] <button>[^\n]*"Test"[^\n]*$/m) || [])[0];
    check('channels: the greyed-out Test button reaches the block at all', !!testLine,
      testLine || 'no line for the Test button');
    check('channels: and it is marked disabled', !!testLine && testLine.includes('disabled'),
      testLine || '');
    await page.locator('textarea').first().fill('');

    const FAKE = '8012345678:AAHrEaLtOkEnVaLuEnOtApLaCeHoLdEr01';
    const token = page.locator('#telegram-bot-token');
    check('channels: the Bot Token field is reachable and labelled', await token.count() === 1,
      `found ${await token.count()}`);
    if (await token.count() === 1) {
      await token.fill(FAKE);
      // The eye toggle sits inside the same relative wrapper as the input.
      await page.locator('#telegram-bot-token').locator('xpath=following-sibling::button[1]').click();
      await page.waitForTimeout(300);
      const revealed = await token.getAttribute('type');
      check('channels: the token is genuinely revealed (type=text), so this is the real case',
        revealed === 'text', `type=${revealed}`);

      await page.getByRole('button', { name: 'Attach current view' }).click();
      await page.waitForTimeout(1500);
      const block = await page.locator('textarea').first().inputValue();
      check('channels: the chip staged a block', block.length > 0);
      check('channels: THE REVEALED TOKEN IS NOT IN THE BLOCK', !block.includes(FAKE),
        block.includes(FAKE) ? 'the bot token leaked into the composer' : '');
      check('channels: the token field is shown as hidden rather than dropped',
        /Bot Token[^\n]*value=\(hidden\)/.test(block) || block.includes('value=(hidden)'));
    }
    check('channels: zero page errors', consoleErrors.length === 0, consoleErrors[0] || '');
    await page.close();
  }

  await context.close();
  await browser.close();

  check('the /tasks identity checks ran', deepChecksRan);

  console.log('\n=== what the staged block actually costs (1280px) ===\n');
  console.log(['route', 'controls', 'block chars', 'block est.tok', 'raw chars', 'raw est.tok', 'saved'].join('\t'));
  for (const r of rows) {
    const saved = r.rawChars ? `${Math.round((1 - r.blockChars / r.rawChars) * 100)}%` : 'n/a';
    console.log([r.route, r.controls, r.blockChars, r.blockTokens, r.rawChars, r.rawTokens, saved].join('\t'));
  }

  const worst = rows.reduce((a, b) => (b.blockTokens > a.blockTokens ? b : a), rows[0] || { blockTokens: 0, route: 'none' });
  check(`worst route stays under the ${TOKEN_CEILING}-token on-demand ceiling`,
    worst.blockTokens < TOKEN_CEILING, `${worst.route} at ${worst.blockTokens} est. tokens`);
  console.log(`\n(worst route: ${worst.route} at ${worst.blockTokens} est. tokens, ceiling ${TOKEN_CEILING})`);
  console.log('\n(raw JSON, for pasting into the plan doc)\n');
  console.log(JSON.stringify(rows, null, 2));

  if (failures) {
    // process.exitCode, NEVER process.exit(1): an immediate exit skips the .finally
    // below and orphans the dashboard this harness spawned, so a later run measures a
    // stale server -- old bundle, old data root -- while reporting success.
    console.log(`\n${failures} FAILED`);
    process.exitCode = 1;
    return;
  }
  console.log('\nall checks passed');
}

main()
  .catch((err) => { console.error('page-context smoke failed:', err); process.exitCode = 1; })
  .finally(() => { child.kill(); });
