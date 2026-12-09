/**
 * REAL CHROME smoke for the Captures page.
 *
 * The page's logic is unit-tested and it typechecks, neither of which proves the
 * thing that matters: that a real browser, pointed at a real server holding real
 * capture files, RENDERS the notes, the REC state, the transcript and a player
 * that can actually fetch bytes.
 *
 * Assertions are made against what the page shows AND against the server where
 * the two could disagree -- the audio element is checked by fetching its own src
 * with a Range request, because an <audio> tag with a broken src looks identical
 * to one with a working src until something plays it.
 *
 * Seed a throwaway data root first (see capture-page-smoke-seed.mjs, which this
 * runs for you) -- never D:\ExSecAI-Data, whose retention sweep is live.
 *
 *   node test/manual/capture-page-browser-smoke.mjs [baseUrl]
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:3996';

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  console.log('the page renders what the server holds:');
  await page.goto(`${BASE}/captures`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1:has-text("Captures")', { timeout: 20000 });

  const nav = page.locator('aside a[href="/captures"]');
  check(await nav.count() > 0, 'the sidebar has a Captures entry');

  // Two seeded captures: one ended with notes, one still recording.
  await page.waitForSelector('text=Board meeting', { timeout: 20000 });
  check(await page.locator('text=Board meeting').count() > 0,
    'the ended capture renders under its title');
  check(await page.locator('text=Phone').first().count() > 0,
    'its device chip names the device');

  console.log('\nthe REC indicator reads SERVER truth, not this tab:');
  // Nothing is recording IN THIS BROWSER -- the live capture belongs to another
  // device entirely, which is exactly the case a local-only indicator misses.
  const rec = page.locator('header a[href="/captures"]');
  check(await rec.count() > 0, 'the header shows a REC pill for another device');
  const recText = await rec.first().innerText();
  check(/Desk PC/.test(recText), `and names the device (${JSON.stringify(recText)})`);
  check(await page.locator('button:has-text("Stop everything")').count() > 0,
    'Stop everything is offered while something is live');

  console.log('\nnotes are the headline, evidence is underneath:');
  await page.locator('button[aria-expanded]:has-text("Board meeting")').first().click();
  await page.waitForSelector('text=Move the vote to Friday', { timeout: 10000 });
  check(true, 'notes.md is rendered in the card');

  const rawToggle = page.locator('button:has-text("Raw transcript")').first();
  check(await rawToggle.count() > 0, 'the raw transcript is present but collapsed');
  await rawToggle.click();
  await page.waitForSelector('text=we should move the vote', { timeout: 10000 });
  check(true, 'and expands to the transcript rows');

  console.log('\nthe player points at bytes that actually exist:');
  const src = await page.locator('audio').first().getAttribute('src');
  check(!!src, `an audio element is offered (${src})`);
  const ranged = await fetch(`${BASE}${src}`, { headers: { Range: 'bytes=0-15' } });
  check(ranged.status === 206, `its src answers a Range request 206 (got ${ranged.status})`);
  check(ranged.headers.get('content-type') === 'audio/webm', 'as audio/webm');

  console.log('\nretention and keep say what is true:');
  check((await page.locator('text=/audio expires in \\d+d/').count()) > 0
    || (await page.locator('text=audio expires today').count()) > 0,
    'the audio line counts down to expiry');
  await page.locator('button:has-text("Keep audio")').first().click();
  await page.waitForSelector('button:has-text("Kept")', { timeout: 10000 });
  const kept = await (await fetch(`${BASE}/api/captures`)).json();
  check(kept.some((c) => c.keep), 'and the toggle reached the server');

  console.log(`\nconsole errors: ${consoleErrors.length}`);
  for (const e of consoleErrors.slice(0, 5)) console.log(`    ${e}`);
  check(consoleErrors.length === 0, 'no console errors');

  await browser.close();
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => {
  console.error('\nsmoke failed:', err);
  process.exit(1);
});
