/**
 * T4: Snapshot & Refs E2E tests
 * T5: Interactions (Click, Fill, Type, Select) E2E tests
 * Requires playwright-cli installed globally and a local HTTP fixture server (headless).
 *
 * Removed cases (agent-browser-only snapshot flags with no playwright-cli equivalent):
 *   T4.4 snapshot -c (compact) -- playwright-cli has no compact snapshot mode.
 * Mapped, not removed: T4.2 (-i) and T4.3 (-i -C) now assert the refs and [cursor=pointer] marks
 * that every playwright-cli snapshot carries; T5.9 focus, T5.13 scrollintoview and T5.2 tab
 * list go through run-code / tab-list because playwright-cli has no command for them.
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
  pwClose,
  uniqueSession,
} from './helpers/playwright-cli-harness.js';

const SESSION = uniqueSession('snap');

/** The e<N> ref of the first snapshot line matching `pattern`. */
function refOf(snapshot, pattern) {
  const line = snapshot.split('\n').find((l) => pattern.test(l));
  assert.ok(line, `no snapshot line matches ${pattern} in:\n${snapshot}`);
  const m = line.match(/\[ref=(\w+)\]/);
  assert.ok(m, `no ref on snapshot line: ${line}`);
  return m[1];
}

describe('T4: Snapshot & Refs', () => {
  let baseUrl;
  let fixtureServer;

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/basic.html`], { session: SESSION });
  });

  after(async () => {
    await pwClose(SESSION);
    await fixtureServer.stop();
  });

  // T4.1: snapshot full tree
  it('T4.1 snapshot returns accessibility tree text', async () => {
    const output = await pwRun(['snapshot'], { session: SESSION, raw: true });
    assert.ok(output.includes('heading "Hello Test"'), `snapshot should include the heading, got: ${output}`);
    assert.ok(output.includes('link "Go to Form"'), 'snapshot should include the link');
  });

  // T4.2: interactive elements carry refs
  it('T4.2 snapshot gives interactive elements [ref=...] references', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    const output = await pwRun(['snapshot'], { session: SESSION, raw: true });
    assert.match(output, /textbox "Name" \[ref=\w+\]/);
    assert.match(output, /checkbox "I agree" \[ref=\w+\]/);
    assert.match(output, /button "Submit" \[ref=\w+\]/);
  });

  // T4.3: cursor-interactive elements are marked
  it('T4.3 snapshot marks cursor-interactive elements', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESSION });
    const output = await pwRun(['snapshot'], { session: SESSION, raw: true });
    assert.match(output, /link "Open in new tab" \[ref=\w+\] \[cursor=pointer\]/);
  });

  // T4.5: snapshot --depth limit
  it('T4.5 snapshot --depth limits tree depth', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESSION });
    const full = await pwRun(['snapshot'], { session: SESSION, raw: true });
    const limited = await pwRun(['snapshot', '--depth=1'], { session: SESSION, raw: true });
    assert.ok(limited.length < full.length,
      `depth-limited snapshot (${limited.length}) should be shorter than full (${full.length})`);
    assert.ok(full.includes('Item 1') && !limited.includes('Item 1'), 'depth 1 should cut the nested items');
  });

  // T4.6: snapshot scoped to a selector
  it('T4.6 snapshot scoped to a selector', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESSION });
    const scoped = await pwRun(['snapshot', '#main'], { session: SESSION, raw: true });
    assert.ok(scoped.includes('Item 1') && scoped.includes('Deep content'), 'scoped snapshot should contain content from #main');
    assert.ok(!scoped.includes('Generated paragraph'), 'scoped snapshot should not contain content outside #main');
  });

  // T4.7: snapshot of one ref returns its subtree
  it('T4.7 snapshot <ref> returns subtree of a specific element', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    const full = await pwRun(['snapshot'], { session: SESSION, raw: true });
    const ref = refOf(full, /combobox "Color"/);
    const output = await pwRun(['snapshot', ref], { session: SESSION, raw: true });
    assert.ok(output.includes('option "Blue"'), `subtree should hold the select options, got: ${output}`);
    assert.ok(!output.includes('Submit'), 'subtree should not hold elements outside the ref');
  });

  // T4.8: snapshot --json
  it('T4.8 snapshot --json returns valid JSON', async () => {
    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESSION });
    const output = await pwRun(['snapshot', '--json'], { session: SESSION });
    const parsed = JSON.parse(output);
    assert.equal(typeof parsed.snapshot, 'string');
    assert.ok(parsed.snapshot.includes('heading "Hello Test"'));
  });

  // T4.9: Ref invalidation after navigation
  it('T4.9 old refs fail after navigation', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    const snap = await pwRun(['snapshot'], { session: SESSION, raw: true });
    const ref = refOf(snap, /textbox "Name"/);

    await pwRun(['goto', `${baseUrl}/basic.html`], { session: SESSION });

    const result = await pwRun(['click', ref], { session: SESSION, expectFailure: true });
    assert.ok(result.includes(`Ref ${ref} not found`), `old ref should be rejected, got: ${result}`);
  });

  // T4.10: Ref reuse within same page
  it('T4.10 refs can be reused within same page', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESSION });
    const snap = await pwRun(['snapshot'], { session: SESSION, raw: true });
    const ref = refOf(snap, /textbox "Name"/);

    const first = await pwRun(['eval', 'el => el.id', ref], { session: SESSION, raw: true });
    const second = await pwRun(['eval', 'el => el.id', ref], { session: SESSION, raw: true });
    assert.equal(first, '"name-input"');
    assert.equal(second, first, 'the same ref should resolve to the same element every time');
  });
});

describe('T5: Interactions (Click, Fill, Type, Select)', () => {
  let baseUrl;
  let fixtureServer;
  const SESS = uniqueSession('interact');

  before(async () => {
    fixtureServer = createFixtureServer();
    baseUrl = await fixtureServer.start();
    await pwRun(['open', `${baseUrl}/interactive.html`], { session: SESS });
  });

  after(async () => {
    await pwClose(SESS);
    await fixtureServer.stop();
  });

  const text = (sel) => pwEval(`document.querySelector(${JSON.stringify(sel)}).textContent`, { session: SESS });
  const value = (sel) => pwEval(`document.querySelector(${JSON.stringify(sel)}).value`, { session: SESS });

  // T5.1: click <ref>
  it('T5.1 click on a snapshot ref triggers expected action', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    const snap = await pwRun(['snapshot'], { session: SESS, raw: true });
    await pwRun(['click', refOf(snap, /button "Click Me"/)], { session: SESS });
    assert.equal(await text('#output'), 'clicked', 'clicking button should update output text');
  });

  // T5.2: click target=_blank opens new tab
  it('T5.2 click with target=_blank opens new tab', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    await pwRun(['click', '#new-tab-link'], { session: SESS });
    const tabs = await pwRun(['tab-list'], { session: SESS, raw: true });
    assert.equal(tabs.split('\n').length, 2, `expected 2 tabs, got: ${tabs}`);
    assert.ok(tabs.includes('/basic.html'), `new tab should hold /basic.html, got: ${tabs}`);
    await pwRun(['tab-close', '1'], { session: SESS });
    const after = await pwRun(['tab-list'], { session: SESS, raw: true });
    assert.equal(after.split('\n').length, 1, `expected 1 tab after close, got: ${after}`);
  });

  // T5.3: dblclick
  it('T5.3 dblclick fires double-click event', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    await pwRun(['dblclick', '#dbl-btn'], { session: SESS });
    assert.equal(await text('#output'), 'double-clicked', 'double-clicking should update output');
  });

  // T5.4: fill clears and fills input
  it('T5.4 fill clears input and fills with new text', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    await pwRun(['fill', '#name-input', 'new-value'], { session: SESS });
    assert.equal(await value('#name-input'), 'new-value', 'fill should replace existing value');
  });

  // T5.5: type appends to existing value
  it('T5.5 type appends to existing input value', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    // The input has value="initial"; put the caret at the end first
    await pwRun(['click', '#name-input'], { session: SESS });
    await pwRun(['press', 'End'], { session: SESS });
    await pwRun(['type', 'appended'], { session: SESS });
    assert.equal(await value('#name-input'), 'initialappended', 'type should append to the existing value');
  });

  // T5.6: select dropdown
  it('T5.6 select changes dropdown value', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    await pwRun(['select', '#color-select', 'blue'], { session: SESS });
    assert.equal(await value('#color-select'), 'blue', 'select should change dropdown value');
  });

  // T5.7: check / uncheck
  it('T5.7 check and uncheck toggle checkbox', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    await pwRun(['check', '#agree-check'], { session: SESS });
    assert.equal(await pwEval('document.getElementById("agree-check").checked', { session: SESS }), true);

    await pwRun(['uncheck', '#agree-check'], { session: SESS });
    assert.equal(await pwEval('document.getElementById("agree-check").checked', { session: SESS }), false);
  });

  // T5.8: hover
  it('T5.8 hover fires mouseenter on the target', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    await pwRun(['hover', '#hover-target'], { session: SESS });
    const cls = await pwEval('document.getElementById("hover-target").className', { session: SESS });
    assert.equal(cls, 'hovered');
  });

  // T5.9: focus (no playwright-cli command: Playwright locator.focus through run-code)
  it('T5.9 focus sets focus on element', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    await pwCode('await page.locator("#email-input").focus();', { session: SESS });
    assert.equal(await pwEval('document.activeElement.id', { session: SESS }), 'email-input');
  });

  // T5.10: upload (playwright-cli: click the file input to open the chooser, then upload)
  it('T5.10 upload attaches file to file input', async () => {
    await pwRun(['goto', `${baseUrl}/form.html`], { session: SESS });
    const tempFile = path.join(os.tmpdir(), `upload-test-${Date.now()}.txt`);
    fs.writeFileSync(tempFile, 'test upload content');
    try {
      await pwRun(['click', '#file-input'], { session: SESS });
      await pwRun(['upload', tempFile], { session: SESS });
      const name = await pwEval('document.getElementById("file-input").files[0].name', { session: SESS });
      assert.equal(name, path.basename(tempFile), 'file input should reflect the uploaded file');
    } finally {
      try { fs.unlinkSync(tempFile); } catch { /* already gone */ }
    }
  });

  // T5.11: drag and drop
  it('T5.11 drag drops the source onto the target', async () => {
    await pwRun(['goto', `${baseUrl}/interactive.html`], { session: SESS });
    await pwRun(['drag', '#drag-source', '#drag-target'], { session: SESS });
    assert.equal(await text('#drag-target'), 'dropped', 'drop handler should have fired');
  });

  // T5.12: scroll
  it('T5.12 mousewheel down increases page scroll position', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    await pwRun(['mousewheel', '0', '500'], { session: SESS });
    const y = await pwEval('window.scrollY', { session: SESS });
    assert.ok(y > 0, `scrollY should be > 0 after scrolling down, got: ${y}`);
  });

  // T5.13: scrollintoview (no playwright-cli command: Playwright scrollIntoViewIfNeeded through run-code)
  it('T5.13 scrolling an element into view brings it into the viewport', async () => {
    await pwRun(['goto', `${baseUrl}/large.html`], { session: SESS });
    const top = 'document.querySelectorAll(".generated")[499].getBoundingClientRect().top';
    assert.ok(await pwEval(top, { session: SESS }) > await pwEval('innerHeight', { session: SESS }),
      'precondition: the last paragraph starts below the viewport');
    await pwCode('await page.locator(".generated").nth(499).scrollIntoViewIfNeeded();', { session: SESS });
    const after = await pwEval(top, { session: SESS });
    assert.ok(after >= 0 && after < await pwEval('innerHeight', { session: SESS }),
      `the last paragraph should be inside the viewport, top is ${after}`);
  });
});
