/**
 * T6: Keyboard Input E2E tests
 * T7: Information Retrieval E2E tests
 * T8: Waiting E2E tests
 * T9: Screenshots & Captures E2E tests
 * Requires playwright-cli installed globally and a local HTTP fixture server (headless).
 *
 * Removed cases (agent-browser-only product feature):
 *   T9.4 screenshot --annotate -- numbered-label overlay screenshots; playwright-cli has no such mode.
 * Mapped, not removed: playwright-cli has no focus / get / is / wait / keyboard-insert command, so
 * T6 focus, T6.5, T7 and T8 read the same browser state through eval and run-code (Playwright
 * locator isVisible / isEnabled / isChecked, waitForSelector / waitForFunction / waitForURL /
 * waitForLoadState / waitForTimeout) and assert the same observable results.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createFixtureServer,
  pwRun,
  pwEval,
  pwCode,
  pwWorkDir,
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

const SESSION = uniqueSession('kbiw');

/** Height in pixels of a PNG file, from its IHDR chunk. */
function pngHeight(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${file} should be a PNG`);
  return buf.readUInt32BE(20);
}

describe('T6: Keyboard Input', () => {
  let baseUrl;
  let fixtureServer;
  const text = (sel) => pwEval(`document.querySelector(${JSON.stringify(sel)}).textContent`, { session: SESSION });
  const value = (sel) => pwEval(`document.querySelector(${JSON.stringify(sel)}).value`, { session: SESSION });
  const focus = (sel) => pwCode(`await page.locator(${JSON.stringify(sel)}).focus();`, { session: SESSION });

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/keyboard.html`], { session: SESSION });
  });

  after(async () => {
    await pwClose(SESSION);
    await fixtureServer.stop();
  });

  // T6.1: press Enter submits focused form
  it('T6.1 press Enter on focused form element', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    await focus('#name-input');
    await pwRun(['press', 'Enter'], { session: SESSION });
    // Form should submit (our form has onsubmit that sets result text)
    assert.equal(await text('#result'), 'submitted', 'pressing Enter should submit form');
  });

  // T6.2: press Tab moves focus
  it('T6.2 press Tab moves focus to next element', async () => {
    await pwRun(['goto', `${baseUrl}/keyboard.html`], { session: SESSION });
    await focus('#text-input');
    await pwRun(['press', 'Tab'], { session: SESSION });
    // Next input should now be focused -- type into it
    await pwRun(['type', 'typed-after-tab'], { session: SESSION });
    assert.equal(await value('#next-input'), 'typed-after-tab', 'Tab should move focus to the next input');
  });

  // T6.3: press Control+a selects all
  it('T6.3 press Control+a selects all text', async () => {
    await pwRun(['goto', `${baseUrl}/keyboard.html`], { session: SESSION });
    await focus('#text-input');
    await pwRun(['press', 'Control+a'], { session: SESSION });
    // After selecting all, typing should replace
    await pwRun(['type', 'replaced'], { session: SESSION });
    assert.equal(await value('#text-input'), 'replaced', 'Control+a then type should replace all text');
  });

  // T6.4: type at the focused element without a selector
  it('T6.4 type writes at the focused element', async () => {
    await pwRun(['goto', `${baseUrl}/keyboard.html`], { session: SESSION });
    await focus('#text-input');
    await pwRun(['press', 'Control+a'], { session: SESSION });
    await pwRun(['type', 'hello-world'], { session: SESSION });
    assert.equal(await value('#text-input'), 'hello-world', 'type should write at the focus');
  });

  // T6.5: insert text without key events (Playwright keyboard.insertText through run-code)
  it('T6.5 inserting text writes it without key events', async () => {
    await pwRun(['goto', `${baseUrl}/keyboard.html`], { session: SESSION });
    await focus('#text-input');
    await pwRun(['press', 'Control+a'], { session: SESSION });
    const logBefore = await text('#key-log');
    await pwCode('await page.keyboard.insertText("inserted-text");', { session: SESSION });
    assert.equal(await value('#text-input'), 'inserted-text');
    assert.equal(await text('#key-log'), logBefore, 'insertText should fire no keydown/keyup events');
  });

  // T6.6: keydown/keyup
  it('T6.6 keydown and keyup for modifier keys', async () => {
    await pwRun(['goto', `${baseUrl}/keyboard.html`], { session: SESSION });
    await pwRun(['keydown', 'Shift'], { session: SESSION });
    await pwRun(['keyup', 'Shift'], { session: SESSION });
    const log = await text('#key-log');
    assert.ok(log.includes('keydown:Shift') && log.includes('keyup:Shift'),
      `keydown/keyup should fire key events, got log: ${log}`);
  });
});

describe('T7: Information Retrieval', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('info');
  const sel = (s) => JSON.stringify(s);

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T7.1: text
  it('T7.1 reading text returns visible text content', async () => {
    const out = await pwRun(['eval', 'el => el.textContent', '#heading'], { session: SESS, raw: true });
    assert.equal(JSON.parse(out), 'Hello Test', 'should return heading text');
  });

  // T7.2: html
  it('T7.2 reading html returns innerHTML', async () => {
    const html = await pwEval(`document.querySelector(${sel('#paragraph')}).innerHTML`, { session: SESS });
    assert.equal(html, 'This is a test paragraph.');
  });

  // T7.3: value
  it('T7.3 reading value returns input value', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    const value = await pwEval('document.getElementById("name-input").value', { session: SESS });
    assert.equal(value, 'initial', 'should return input value attribute');
  });

  // T7.4: attribute
  it('T7.4 reading an attribute returns it', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    const href = await pwEval('document.getElementById("link").getAttribute("href")', { session: SESS });
    assert.equal(href, '/form.html');
  });

  // T7.5: title
  it('T7.5 title is reported by the page and by the command output', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    assert.equal(await pwEval('document.title', { session: SESS }), 'Basic Test Page');
    const out = await pwRun(['snapshot'], { session: SESS });
    assert.ok(out.includes('Page Title: Basic Test Page'), `snapshot header should carry the title, got: ${out}`);
  });

  // T7.6: url
  it('T7.6 the current URL is reported by the page and by the command output', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    const url = await pwEval('location.href', { session: SESS });
    assert.equal(url, `${baseUrl}/basic.html`);
    const out = await pwRun(['snapshot'], { session: SESS });
    assert.ok(out.includes(`Page URL: ${baseUrl}/basic.html`), `snapshot header should carry the URL, got: ${out}`);
  });

  // T7.7: count
  it('T7.7 counting elements returns the right number', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    const count = await pwCode('return await page.locator(".item").count();', { session: SESS });
    assert.equal(count, 5, `should count 5 .item elements, got: ${count}`);
  });

  // T7.8: bounding box
  it('T7.8 bounding box has a position and a size', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    const box = await pwCode('return await page.locator("#heading").boundingBox();', { session: SESS });
    assert.ok(box.width > 0 && box.height > 0, `heading should have a size, got: ${JSON.stringify(box)}`);
    assert.ok(box.x >= 0 && box.y >= 0, `heading should have a position, got: ${JSON.stringify(box)}`);
  });

  // T7.9: computed styles
  it('T7.9 computed styles are returned', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    const display = await pwEval('getComputedStyle(document.getElementById("hidden")).display', { session: SESS });
    assert.equal(display, 'none');
    const shown = await pwEval('getComputedStyle(document.getElementById("visible")).display', { session: SESS });
    assert.equal(shown, 'block');
  });

  // T7.10: visible element
  it('T7.10 a visible element is visible', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    assert.equal(await pwCode('return await page.locator("#visible").isVisible();', { session: SESS }), true);
  });

  // T7.11: hidden element
  it('T7.11 a hidden element is not visible', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    assert.equal(await pwCode('return await page.locator("#hidden").isVisible();', { session: SESS }), false);
  });

  // T7.12: enabled
  it('T7.12 enabled state is reported correctly', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    assert.equal(await pwCode('return await page.locator("#name-input").isEnabled();', { session: SESS }), true);
    assert.equal(await pwCode('return await page.locator("#disabled-input").isEnabled();', { session: SESS }), false);
  });

  // T7.13: checked
  it('T7.13 checked state is reported correctly', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    assert.equal(await pwCode('return await page.locator("#agree-check").isChecked();', { session: SESS }), false);
  });
});

describe('T8: Waiting', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('wait');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/interactive.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T8.1: wait for dynamically-added element
  it('T8.1 waiting for an element waits for a dynamic element', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    // The page adds #dynamic-element after 1s
    await pwCode('await page.waitForSelector("#dynamic-element");', { session: SESS });
    const text = await pwEval('document.getElementById("dynamic-element").textContent', { session: SESS });
    assert.equal(text, 'I appeared!', 'should find dynamically added element');
  });

  // T8.2: wait ms
  it('T8.2 waiting milliseconds pauses execution', async () => {
    const elapsed = await pwCode('const t = Date.now(); await page.waitForTimeout(1000); return Date.now() - t;', { session: SESS });
    assert.ok(elapsed >= 900, `should wait ~1000ms, waited ${elapsed}ms`);
  });

  // T8.3: wait for text
  it('T8.3 waiting for text waits for it to appear', async () => {
    // "I appeared!" text shows up 1s after load; reload and check in one in-page step so the CLI start-up time cannot skew it
    const seen = await pwCode(`
      const has = () => page.evaluate(() => document.body.innerText.includes("I appeared!"));
      await page.reload();
      const before = await has();
      await page.getByText("I appeared!").waitFor();
      return { before, after: await has() };`, { session: SESS });
    assert.deepEqual(seen, { before: false, after: true });
  });

  // T8.4: wait for URL
  it('T8.4 waiting for a URL pattern follows the redirect', async () => {
    // /redirect answers 302 to /success
    await pwRun(['goto', `${baseUrl}/redirect`], { session: SESS });
    await pwCode('await page.waitForURL("**/success");', { session: SESS });
    const url = await pwEval('location.href', { session: SESS });
    assert.equal(url, `${baseUrl}/success`);
  });

  // T8.5: wait for domcontentloaded
  it('T8.5 waiting for domcontentloaded resolves when DOM ready', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    await pwCode('await page.waitForLoadState("domcontentloaded");', { session: SESS });
    assert.notEqual(await pwEval('document.readyState', { session: SESS }), 'loading');
  });

  // T8.6: wait for a JS condition
  it('T8.6 waiting for a JS condition', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    // window.ready is set to true after 1.5s
    await pwCode('await page.waitForFunction("window.ready === true");', { session: SESS });
    assert.equal(await pwEval('window.ready', { session: SESS }), true);
  });

  // T8.7: wait timeout for non-existent element
  it('T8.7 waiting for a non-existent element times out', async () => {
    const result = await pwRun(
      ['run-code', 'async page => { await page.waitForSelector("#does-not-exist", { timeout: 2000 }); }'],
      { session: SESS, expectFailure: true },
    );
    assert.ok(result.startsWith('### Error') && result.includes('TimeoutError'),
      `should time out for non-existent element, got: ${result}`);
  });
});

describe('T9: Screenshots & Captures', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('screen');
  const tmp = (name) => path.join(os.tmpdir(), `pw-${name}-${Date.now()}`);

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  // T9.1: screenshot default
  it('T9.1 screenshot creates PNG file', async () => {
    const output = await pwRun(['screenshot'], { session: SESS });
    const m = output.match(/\[Screenshot of viewport\]\(([^)]+\.png)\)/);
    assert.ok(m, `screenshot should report the file path, got: ${output}`);
    const file = path.join(pwWorkDir(), m[1]);
    assert.ok(fs.statSync(file).size > 0, 'default screenshot file should exist and not be empty');
    assert.ok(pngHeight(file) > 0);
  });

  // T9.2: screenshot to specific path
  it('T9.2 screenshot saves to specified path', async () => {
    const tempPath = tmp('screenshot') + '.png';
    await pwRun(['screenshot', `--filename=${tempPath}`], { session: SESS });
    assert.ok(fs.existsSync(tempPath), 'screenshot file should exist at specified path');
    assert.ok(fs.statSync(tempPath).size > 0, 'screenshot file should not be empty');
    fs.unlinkSync(tempPath);
  });

  // T9.3: screenshot --full-page
  it('T9.3 screenshot --full-page captures the full page', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    const normalPath = tmp('normal') + '.png';
    const fullPath = tmp('full') + '.png';
    await pwRun(['screenshot', `--filename=${normalPath}`], { session: SESS });
    await pwRun(['screenshot', '--full-page', `--filename=${fullPath}`], { session: SESS });
    const normalHeight = pngHeight(normalPath);
    const fullHeight = pngHeight(fullPath);
    assert.ok(fullHeight > normalHeight,
      `full page (${fullHeight}px) should be taller than the viewport (${normalHeight}px)`);
    fs.unlinkSync(normalPath);
    fs.unlinkSync(fullPath);
  });

  // T9.5: pdf
  it('T9.5 pdf creates valid PDF file', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESS });
    const pdfPath = tmp('test') + '.pdf';
    await pwRun(['pdf', `--filename=${pdfPath}`], { session: SESS });
    assert.ok(fs.existsSync(pdfPath), 'PDF file should exist');
    const content = fs.readFileSync(pdfPath);
    assert.ok(content.length > 0, 'PDF should not be empty');
    // PDF files start with %PDF
    assert.ok(content.toString('ascii', 0, 4) === '%PDF', 'file should be a valid PDF');
    fs.unlinkSync(pdfPath);
  });
});
